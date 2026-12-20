/**
 * Alimentador de precios de H10X Lend en Arc: horario de la bolsa de EE. UU., lectura de las fuentes (Chainlink en
 * Arbitrum y el oráculo de SODAX, las dos fuera de la cadena) y la regla de cuándo publicar y cuándo llamar a
 * actualizar(). Es la misma lógica que el alimentador de Hedera (h10x-lend v0.7.1, scripts/lib/alimentador.ts),
 * portada a JavaScript sin dependencias; solo cambia lo que toca a la red en la que se escribe (gas en USDC de Arc).
 * Todo lo que no escribe en la red está aquí, separado del bucle (scripts/alimentador.mjs), para probarlo sin red
 * (scripts/pruebas-alimentador.mjs).
 */

/* HORARIO DE LA BOLSA DE NUEVA YORK (sesión regular) */

/** Festivos (cerrado) y cierres anticipados (13:00) de la NYSE, en fecha de Nueva York. */
export const CALENDARIO_NYSE = {
  festivos: [
    '2026-12-25',
    '2027-01-01', '2027-01-18', '2027-02-15', '2027-03-26', '2027-05-31', '2027-06-18', '2027-07-05',
    '2027-09-06', '2027-11-25', '2027-12-24',
  ],
  cierreTemprano: ['2026-12-24', '2027-11-26'],
  /** Último día cubierto. Después, el alimentador avisa y supone días laborables normales. */
  hasta: '2027-12-31',
};

const APERTURA_MIN = 9 * 60 + 30; // 9:30
const CIERRE_MIN = 16 * 60; // 16:00
const CIERRE_TEMPRANO_MIN = 13 * 60; // 13:00

/** Fecha (AAAA-MM-DD), día de la semana (1 = lunes … 7 = domingo) y minuto del día en Nueva York. */
export function horaNuevaYork(fecha) {
  const partes = Object.fromEntries(
    new Intl.DateTimeFormat('en-US', {
      timeZone: 'America/New_York',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      weekday: 'short',
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
    })
      .formatToParts(fecha)
      .map((p) => [p.type, p.value]),
  );
  const semana = { Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6, Sun: 7 }[partes.weekday] ?? 0;
  return { dia: `${partes.year}-${partes.month}-${partes.day}`, semana, minuto: Number(partes.hour) * 60 + Number(partes.minute) };
}

/** ¿Está la bolsa de Nueva York en sesión regular? { abierta, motivo, fueraDeCalendario }. */
export function estadoBolsa(fecha) {
  const { dia, semana, minuto } = horaNuevaYork(fecha);
  const fueraDeCalendario = dia > CALENDARIO_NYSE.hasta;
  if (semana >= 6) return { abierta: false, motivo: 'fin de semana', fueraDeCalendario };
  if (CALENDARIO_NYSE.festivos.includes(dia)) return { abierta: false, motivo: `festivo en Nueva York (${dia})`, fueraDeCalendario };
  const cierre = CALENDARIO_NYSE.cierreTemprano.includes(dia) ? CIERRE_TEMPRANO_MIN : CIERRE_MIN;
  if (minuto < APERTURA_MIN) return { abierta: false, motivo: 'antes de la apertura, a las 9:30 en Nueva York', fueraDeCalendario };
  if (minuto >= cierre) return { abierta: false, motivo: `después del cierre, a las ${cierre === CIERRE_MIN ? '16:00' : '13:00'} en Nueva York`, fueraDeCalendario };
  return { abierta: true, motivo: '', fueraDeCalendario };
}

/** Hora UNIX (segundos) de la apertura de hoy (9:30 en Nueva York). */
export function inicioSesion(fecha) {
  const s = Math.floor(fecha.getTime() / 1000);
  const { minuto } = horaNuevaYork(fecha);
  return s - (minuto - APERTURA_MIN) * 60 - (s % 60);
}

/* REGLA DE PUBLICACIÓN */

export const REGLA = {
  /** Cada cuánto se miran las fuentes (fuera de la cadena: no cuesta nada). */
  cadaMs: 30_000,
  /** Se publica si el precio se ha movido al menos esto (en puntos básicos: 20 = 0,2 %)… */
  movimientoBps: 20n,
  /** …o si lo último publicado tiene más de estos segundos. El oráculo da por viejo un precio de más de 900. */
  latidoS: 600,
  /** Una vela de SODAX vale si tiene menos de estos segundos. */
  maxEdadSodaxS: 300,
  /** Un precio de Chainlink vale si su ronda tiene menos de esto (sus feeds de acciones se refrescan como mínimo cada 24 h). */
  maxEdadChainlinkS: 26 * 3600,
  /** Un precio de Chainlink de una sesión anterior solo vale si SODAX está a menos de esto (0,5 %, su desviación). */
  coincidenciaAnteriorBps: 50n,
  /** Tras el freno, actualizar() se repite como mucho cada tantos segundos (por si es un evento corporativo). */
  reintentoFrenoS: 600,
  /** Aviso (no bloquea) si Chainlink y SODAX se separan más que esto. El oráculo pausa con más del 1,5 %. */
  avisoDesacuerdoBps: 150n,
  /** actualizar() de un oráculo sin freno si su precio se separa de la EMA al menos esto (100 = 1 %)… */
  desviacionActualizarBps: 100n,
  /** …o, cada `latidoActualizarS`, si se separa al menos esto (la EMA tiene vida de 1 hora: así no se queda atrás). */
  desviacionLatidoBps: 25n,
  latidoActualizarS: 900,
  /** Arc: USDC (gas) del alimentador. Aviso por debajo de… */
  usdcAviso: 1,
  /** …y deja de escribir por debajo de… */
  usdcMinimo: 0.1,
  /** Si la tarifa base de Arc pasa de esto (gwei), no envía: con la bolsa abierta, el precio caduca y el mercado se cierra solo. */
  maxGwei: 1500,
};

/** Diferencia relativa entre dos precios en puntos básicos (valor absoluto). */
export function difBps(a, b) {
  if (a === 0n || b === 0n) return 10_000n;
  const d = a > b ? a - b : b - a;
  return (d * 10_000n) / b;
}

/** ¿Hay que publicar `nuevo` dado lo último publicado ({ precio18, fecha } o null)? Devuelve el motivo o null. */
export function motivoPublicar(ultimo, nuevo, ahoraS) {
  if (nuevo <= 0n) return null;
  if (!ultimo || ultimo.precio18 === 0n) return 'primer precio';
  const bps = difBps(nuevo, ultimo.precio18);
  if (bps >= REGLA.movimientoBps) return `movimiento del ${(Number(bps) / 100).toFixed(2)} %`;
  if (ahoraS - ultimo.fecha >= REGLA.latidoS) return `latido (${Math.round((ahoraS - ultimo.fecha) / 60)} min)`;
  return null;
}

/**
 * ¿Se puede publicar este precio de Chainlink? Sus feeds de acciones solo cambian con un movimiento del 0,5 % o cada
 * 24 h, así que al abrir puede seguir marcando el cierre anterior aunque haya un hueco. Vale si es de esta sesión o, si
 * es anterior, si SODAX dice lo mismo (a menos del 0,5 %).
 */
export function chainlinkValido(cl, sodax, apertura) {
  if (!cl) return null;
  if (cl.fechaFuente >= apertura) return cl;
  if (sodax && difBps(cl.precio18, sodax.precio18) <= REGLA.coincidenciaAnteriorBps) return cl;
  return null;
}

/* PIZARRAS, LENTE Y ACTUALIZAR() */

const MAX_PRECIO = 1n << 192n;

/** Entrada de PizarraPrecios.publicar(): índice en los 64 bits altos y precio (18 decimales) en los 192 bajos. */
export function entradaPizarra(indice, precio18) {
  if (!Number.isInteger(indice) || indice < 0 || indice >= 2 ** 32) throw new Error(`índice de pizarra inválido: ${indice}`);
  if (precio18 <= 0n || precio18 >= MAX_PRECIO) throw new Error(`precio fuera de rango: ${precio18}`);
  return (BigInt(indice) << 192n) | precio18;
}

export const CAMPOS_LENTE_MERCADO = 27;

/** Estado del oráculo del mercado `k` en la lista plana de Lente.mercados() (campos 7-17 de cada mercado). */
export function estadoDeLente(datos, k) {
  const o = k * CAMPOS_LENTE_MERCADO;
  if (datos.length < o + CAMPOS_LENTE_MERCADO) throw new Error(`la Lente devolvió ${datos.length} campos; faltan los del mercado ${k}`);
  return {
    responde: datos[o + 7] === 1n,
    precio: datos[o + 8],
    /** 0 = ok, 1 = cerrado, 2 = desacuerdo. */
    lectura: Number(datos[o + 9]),
    /** Separación del precio de la EMA (18 decimales: 1e18 = 100 %). */
    desviacion: datos[o + 10],
    frenoHasta: datos[o + 11],
    ema: datos[o + 12],
    cerradoGuardian: datos[o + 14] === 1n,
    /** Ventana exclusiva de la subasta: inicio = fin del freno; (0, 0) sin freno. */
    ventanaInicio: datos[o + 15],
    ventanaFin: datos[o + 16],
    umbral: datos[o + 17],
  };
}

/** WAD (1e18 = 100 %) → puntos básicos. */
export const wadABps = (x) => (x * 10_000n) / 10n ** 18n;

/**
 * ¿Hay que llamar a actualizar() en este oráculo? Devuelve el motivo o null. actualizar() es lo que mueve la EMA y el
 * freno; price() lee las fuentes al momento, así que no hace falta llamarlo con cada precio. Sí hace falta:
 *  - para iniciar la EMA;
 *  - si el precio se separa de la EMA más que el umbral sin un freno que valga (price() revierte hasta que haya freno);
 *  - durante un freno, con cada precio nuevo (el freno sigue al precio) y al acabar la ventana y la exclusiva (si no,
 *    pasada la gracia, price() revierte);
 *  - para que la EMA no se quede atrás: con una separación del 1 %, o cada 15 min con una del 0,25 %.
 * c: { publicado, ahoraS, ultimaS, ultimoReintentoFrenoS }.
 */
export function motivoActualizar(e, c) {
  if (!e.responde || e.cerradoGuardian || e.lectura !== 0) return null; // sin precio válido, actualizar() no hace nada
  if (e.ema === 0n) return 'iniciar la media';
  const hayFreno = e.ventanaInicio !== 0n;
  if (e.desviacion > e.umbral && e.frenoHasta === 0n) return `freno (separación del ${(Number(wadABps(e.desviacion)) / 100).toFixed(2)} %)`;
  if (hayFreno) {
    if (BigInt(c.ahoraS) >= e.ventanaFin && c.ahoraS - c.ultimoReintentoFrenoS >= REGLA.reintentoFrenoS) return 'fin del freno y de la exclusiva';
    return c.publicado ? 'el freno sigue al precio' : null;
  }
  const bps = wadABps(e.desviacion);
  if (bps >= REGLA.desviacionActualizarBps) return `media (separación del ${(Number(bps) / 100).toFixed(2)} %)`;
  if (bps >= REGLA.desviacionLatidoBps && c.ahoraS - c.ultimaS >= REGLA.latidoActualizarS) return `media (latido, ${(Number(bps) / 100).toFixed(2)} %)`;
  return null;
}

/* CONVERSIONES */

/** Texto decimal ("239.19") → entero con 18 decimales. null si no es un número positivo. */
export function decimalA18(texto) {
  const s = String(texto).trim();
  if (!/^\d+(\.\d+)?$/.test(s)) return null;
  const [ent, dec = ''] = s.split('.');
  const v = BigInt(ent) * 10n ** 18n + BigInt((dec + '0'.repeat(18)).slice(0, 18));
  return v > 0n ? v : null;
}

/** Respuesta de Chainlink con `decimales` → 18 decimales. */
export function chainlinkA18(respuesta, decimales) {
  return decimales <= 18 ? respuesta * 10n ** BigInt(18 - decimales) : respuesta / 10n ** BigInt(decimales - 18);
}

/** 18 decimales → texto con 2 decimales (para el registro). */
export const usd18 = (v) => (Number(v / 10n ** 14n) / 10_000).toFixed(2);

/* FUENTES (fuera de la cadena) */

const LATEST_ROUND_DATA = '0xfeaf968c';

/**
 * latestRoundData() de un proxy de Chainlink por JSON-RPC. null si la respuesta no vale o es vieja.
 * pedir(url, init) → { ok, status, json() } (fetch, o una respuesta simulada en las pruebas).
 */
export async function leerChainlink(pedir, rpc, proxy, decimales, ahoraS) {
  const r = await pedir(rpc, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'eth_call', params: [{ to: proxy, data: LATEST_ROUND_DATA }, 'latest'] }),
  });
  if (!r.ok) throw new Error(`RPC de Arbitrum: HTTP ${r.status}`);
  const j = await r.json();
  if (!j.result || j.result.length < 2 + 64 * 5) throw new Error(`RPC de Arbitrum: ${j.error?.message ?? 'sin resultado'}`);
  const h = j.result.slice(2);
  const palabra = (i) => BigInt(`0x${h.slice(i * 64, (i + 1) * 64)}`);
  let respuesta = palabra(1);
  if (respuesta >> 255n) respuesta -= 1n << 256n; // int256
  const actualizado = Number(palabra(3));
  if (respuesta <= 0n || actualizado === 0) return null;
  if (ahoraS - actualizado > REGLA.maxEdadChainlinkS) return null;
  return { precio18: chainlinkA18(respuesta, decimales), fechaFuente: actualizado };
}

export const SODAX_API = 'https://api.sodax.com';

/** Última vela de 1 minuto del oráculo de SODAX (API pública, sin clave). null si no hay una reciente. */
export async function leerSodax(pedir, simbolo, ahoraS) {
  const desde = ahoraS - 900;
  const url = `${SODAX_API}/v1/be/oracle/candles?symbol=${encodeURIComponent(simbolo)}&interval=1m&from=${desde}&to=${ahoraS + 60}`;
  const r = await pedir(url);
  if (!r.ok) throw new Error(`SODAX: HTTP ${r.status}`);
  const j = await r.json();
  const velas = (j.candles ?? []).filter((v) => typeof v.timestamp === 'number' && v.close);
  if (!velas.length) return null;
  const ultima = velas.reduce((a, b) => (b.timestamp > a.timestamp ? b : a));
  if (ahoraS - ultima.timestamp > REGLA.maxEdadSodaxS) return null;
  const precio18 = decimalA18(ultima.close);
  return precio18 ? { precio18, fechaFuente: ultima.timestamp } : null;
}

/** Lista de feeds de Chainlink en Arbitrum, la misma que usa docs.chain.link. */
export const LISTA_CHAINLINK_ARBITRUM = 'https://reference-data-directory.vercel.app/feeds-ethereum-mainnet-arbitrum-1.json';
/** RPC público de Arbitrum One (Offchain Labs). Se puede cambiar con ARC_RPC_ARBITRUM en .env.alimentador. */
export const RPC_ARBITRUM = 'https://arb1.arbitrum.io/rpc';
