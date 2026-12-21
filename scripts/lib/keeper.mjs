/**
 * Keeper de liquidaciones de H10X Lend (v0.6), sin red: reglas y codificación. Las prueba scripts/pruebas-keeper.mjs.
 *
 * Las liquidaciones de H10X Lend son subastas holandesas: la bonificación del liquidador empieza baja y sube con el
 * tiempo, y se la lleva quien acepte la más baja. Este keeper de referencia hace las dos:
 * - Pre-liquidación (PreLiquidacionSubasta): si una posición que la tiene autorizada entra en la franja (preLLTV < LTV
 *   <= LLTV), abre su subasta y pre-liquida cuando la bonificación llega a su mínimo (por defecto el 1 %, frente al
 *   5 % que daría la curva fija). El contrato limita la bonificación a la de la curva fija para ese LTV (cerca del
 *   preLLTV es muy poca): si ese tope queda por debajo del mínimo, pre-liquida al llegar al tope, porque esperar ya no
 *   la sube. Si la posición sale de la franja con la subasta abierta, la cierra.
 * - Liquidación tras una caída brusca (LiquidadorSubasta): durante la ventana exclusiva del oráculo, liquida cuando la
 *   bonificación llega a su mínimo; el resto de la garantía vuelve al prestatario. Fuera de la ventana, por Morpho.
 * Toda llamada se prueba antes en seco (eth_call): lo que revertiría no se envía.
 */
import { keccak256 } from './direccion.mjs';
import { selector } from './evm.mjs';

export const WAD = 10n ** 18n;
export const MAX = (1n << 256n) - 1n;
const PARTES_VIRTUALES = 1_000_000n;
const TUPLA = '(address,address,address,address,uint256)';

export const REGLA_KEEPER = {
  cadaMs: 15_000,
  /** Bonificación mínima para pre-liquidar (1 % = 0,01e18) y para liquidar en la subasta tras una caída. */
  bonusMinPre: 10n ** 16n,
  toleranciaTope: 10n ** 13n, // 0,001 %: el interés y el redondeo mueven el tope del contrato un poco
  bonusMinSubasta: 10n ** 16n,
  /** De lo que permite el límite de cierre, se devuelve un 99 % (el interés de unos segundos no lo hace revertir). */
  margenCierre: 99n,
  /** Tras intentar algo con una posición, no se repite en ese tiempo. */
  esperaTrasIntentoS: 30,
  /** Aviso si a la wallet del keeper le queda menos USDC que esto (gas y préstamos que devuelve). */
  usdcAviso: 2,
  ventanaLogs: 9_999, // el RPC de Arc no da registros de más de 10.000 bloques por consulta (error -32012)
  pausaLogsMs: 400, // entre consultas de registros: el RPC público corta con HTTP 429 si se le pide muy deprisa
  esperaLimiteMs: 20_000, // tras un 429 que ya no se resolvió reintentando: se espera y se repite el mismo tramo
};

export const SEL = {
  position: selector('position(bytes32,address)'),
  market: selector('market(bytes32)'),
  isAuthorized: selector('isAuthorized(address,address)'),
  liquidate: selector(`liquidate(${TUPLA},address,uint256,uint256,bytes)`),
  allowance: selector('allowance(address,address)'),
  approve: selector('approve(address,uint256)'),
  balanceOf: selector('balanceOf(address)'),
  consultar: selector('consultar()'),
  bonusPre: selector('bonusActual(address)'),
  abrir: selector('abrir(address)'),
  cerrar: selector('cerrar(address)'),
  preLiquidate: selector('preLiquidate(address,uint256,uint256,bytes)'),
  preParams: selector('preLiquidationParams()'),
  bonusSubasta: selector(`bonusActual(${TUPLA})`),
  liquidar: selector(`liquidar(${TUPLA},address,uint256,uint256,address)`),
  actualizar: selector('actualizar()'),
};
export const EVENTO_BORROW = '0x' + keccak256(Buffer.from('Borrow(bytes32,address,address,address,uint256,uint256)')).toString('hex');

export const palabra = (v) => {
  const n = BigInt(v);
  if (n < 0n || n >= 1n << 256n) throw new Error('ABI: fuera de uint256');
  return n.toString(16).padStart(64, '0');
};
export const dir = (hex) => {
  if (!/^0x[0-9a-fA-F]{40}$/.test(hex)) throw new Error(`dirección inválida: ${hex}`);
  return hex.slice(2).toLowerCase().padStart(64, '0');
};
const b32 = (hex) => {
  if (!/^0x[0-9a-fA-F]{64}$/.test(hex)) throw new Error(`bytes32 inválido: ${hex}`);
  return hex.slice(2).toLowerCase();
};
export const tupla = (mp) => dir(mp.prestamo) + dir(mp.garantia) + dir(mp.oraculo) + dir(mp.irm) + palabra(mp.lltv);
/** id de Morpho de un MarketParams: keccak256(abi.encode(mp)). */
export const idDe = (mp) => '0x' + keccak256(Buffer.from(tupla(mp), 'hex')).toString('hex');
export const palabras = (hex) => {
  const h = String(hex).replace(/^0x/, '');
  return Array.from({ length: Math.floor(h.length / 64) }, (_, i) => BigInt('0x' + h.slice(i * 64, (i + 1) * 64)));
};
const VACIO = palabra(0); // bytes vacíos: largo 0

/* LLAMADAS */

export const llamar = {
  position: (id, cuenta) => '0x' + SEL.position + b32(id) + dir(cuenta),
  market: (id) => '0x' + SEL.market + b32(id),
  isAuthorized: (quien, a) => '0x' + SEL.isAuthorized + dir(quien) + dir(a),
  allowance: (duenio, gastador) => '0x' + SEL.allowance + dir(duenio) + dir(gastador),
  approve: (gastador, cantidad) => '0x' + SEL.approve + dir(gastador) + palabra(cantidad),
  balanceOf: (cuenta) => '0x' + SEL.balanceOf + dir(cuenta),
  consultar: () => '0x' + SEL.consultar,
  bonusPre: (prestatario) => '0x' + SEL.bonusPre + dir(prestatario),
  abrir: (prestatario) => '0x' + SEL.abrir + dir(prestatario),
  cerrar: (prestatario) => '0x' + SEL.cerrar + dir(prestatario),
  // preLiquidate(borrower, seizedAssets, repaidShares, data): 4 palabras de cabecera y los bytes vacíos.
  preLiquidate: (prestatario, incautar, partes) => '0x' + SEL.preLiquidate + dir(prestatario) + palabra(incautar) + palabra(partes) + palabra(32 * 4) + VACIO,
  preParams: () => '0x' + SEL.preParams,
  bonusSubasta: (mp) => '0x' + SEL.bonusSubasta + tupla(mp),
  liquidar: (mp, prestatario, incautar, partes, receptor) => '0x' + SEL.liquidar + tupla(mp) + dir(prestatario) + palabra(incautar) + palabra(partes) + dir(receptor),
  // liquidate(marketParams, borrower, seizedAssets, repaidShares, data): 5 + 4 palabras de cabecera.
  liquidate: (mp, prestatario, incautar, partes) => '0x' + SEL.liquidate + tupla(mp) + dir(prestatario) + palabra(incautar) + palabra(partes) + palabra(32 * 9) + VACIO,
  actualizar: () => '0x' + SEL.actualizar,
};

/* RESPUESTAS */

export function leerPosicion(hex) {
  const w = palabras(hex);
  if (w.length < 3) throw new Error('position(): respuesta corta');
  return { partesDeposito: w[0], partes: w[1], garantia: w[2] };
}
export function leerMercado(hex) {
  const w = palabras(hex);
  if (w.length < 6) throw new Error('market(): respuesta corta');
  return { depositado: w[0], partesDepositadas: w[1], prestado: w[2], partesPrestadas: w[3], ultima: w[4], comision: w[5] };
}
/** consultar() del H10X Oracle: precio (USD u otra moneda del préstamo por token, 18 decimales) y lectura (0 = vale). */
export function leerConsulta(hex) {
  const w = palabras(hex);
  if (w.length < 4) throw new Error('consultar(): respuesta corta');
  return { precio: w[0], lectura: Number(w[1]), desviacion: w[2], frenoHasta: w[3] };
}
export function leerBonusPre(hex) {
  const w = palabras(hex);
  if (w.length < 3) throw new Error('bonusActual(): respuesta corta');
  return { preLIF: w[0], desde: w[1], abierta: w[2] === 1n };
}
export function leerParamsPre(hex) {
  const w = palabras(hex);
  if (w.length < 6) throw new Error('preLiquidationParams(): respuesta corta');
  return { preLltv: w[0], preLCF1: w[1], preLCF2: w[2], preLIF1: w[3], preLIF2: w[4], oraculo: '0x' + w[5].toString(16).padStart(40, '0') };
}
export function leerBonusSubasta(hex) {
  const w = palabras(hex);
  if (w.length < 4) throw new Error('bonusActual(mp): respuesta corta');
  return { bonus: w[0], bonusMaximo: w[1], inicio: w[2], fin: w[3] };
}
/** Prestatario e id de un registro Borrow de Morpho (id y onBehalf van indexados). */
export function deBorrow(log) {
  if (log.topics?.[0]?.toLowerCase() !== EVENTO_BORROW || log.topics.length < 3) return null;
  return { id: log.topics[1].toLowerCase(), prestatario: '0x' + log.topics[2].slice(-40).toLowerCase() };
}

/* CUENTAS (como Morpho) */

export const aActivosArriba = (partes, activos, partesTotales) => {
  const den = partesTotales + PARTES_VIRTUALES;
  return (partes * (activos + 1n) + den - 1n) / den;
};
export const aActivosAbajo = (partes, activos, partesTotales) => (partes * (activos + 1n)) / (partesTotales + PARTES_VIRTUALES);
/** LIF de Morpho para un LLTV: min(1,15; 1 / (1 − 0,3 · (1 − LLTV))). */
export const lifDe = (lltv) => {
  const l = (WAD * WAD) / (WAD - (3n * 10n ** 17n * (WAD - lltv)) / WAD);
  return l < 115n * 10n ** 16n ? l : 115n * 10n ** 16n;
};
/** Garantía valorada en unidades del token del préstamo: garantía × precio (18 dec.) / 10^(18 + decG − decP). */
export const valorGarantia = (garantia, precio18, decGarantia, decPrestamo) => (garantia * precio18) / 10n ** BigInt(18 + decGarantia - decPrestamo);
export const pct = (wad) => `${(Number((wad * 10_000n) / WAD) / 100).toFixed(2)} %`;

/**
 * Qué hacer con una posición en esta vuelta.
 * e = { mercado, pos, precio, lectura, decGarantia, decPrestamo, lltv, pre: {params, autorizado, bonus} | null,
 *       subasta: {bonus, bonusMaximo, inicio, fin} | null, ahoraS }
 * Devuelve { tipo, motivo, incautar?, partes?, deuda? } con tipo: nada · quitar · abrir · cerrar · preliquidar ·
 * subasta · liquidar.
 */
export function decidir(e, regla = REGLA_KEEPER) {
  const { mercado: m, pos } = e;
  const deuda = aActivosArriba(pos.partes, m.prestado, m.partesPrestadas);
  if (pos.partes === 0n) return { tipo: 'quitar', motivo: 'sin deuda' };
  if (e.lectura !== 0 || e.precio === 0n) return { tipo: 'nada', motivo: 'sin precio (mercado cerrado)' };
  const valor = valorGarantia(pos.garantia, e.precio, e.decGarantia, e.decPrestamo);
  const ltv = valor > 0n ? (deuda * WAD) / valor : MAX;
  const base = { deuda, ltv };

  // Liquidable en Morpho: por encima del LLTV.
  if (valor === 0n || deuda * WAD > valor * e.lltv) {
    const lif = lifDe(e.lltv);
    const s = e.subasta;
    const enVentana = s && s.inicio > 0n && BigInt(e.ahoraS) >= s.inicio && BigInt(e.ahoraS) < s.fin;
    if (enVentana) {
      if (s.bonus < regla.bonusMinSubasta) return { ...base, tipo: 'nada', motivo: `subasta del liquidador abierta: bonificación ${pct(s.bonus)}, espero a ${pct(regla.bonusMinSubasta)}` };
      // Con la bonificación de Morpho (LIF) la garantía alcanza: toda la deuda. Si alcanza solo con la de la subasta,
      // casi toda la garantía (el contrato no deja llevársela entera si la deuda incobrable es evitable). Si no
      // alcanza ni así, toda la garantía (deuda incobrable inevitable).
      if ((deuda * lif) / WAD <= valor) return { ...base, tipo: 'subasta', partes: pos.partes, incautar: 0n, motivo: `subasta del liquidador al ${pct(s.bonus)} (Morpho daría ${pct(lif - WAD)})` };
      if ((valor * WAD) / (WAD + s.bonus) >= deuda) return { ...base, tipo: 'subasta', partes: 0n, incautar: (pos.garantia * 999n) / 1000n, motivo: `subasta del liquidador al ${pct(s.bonus)}, casi toda la garantía` };
      return { ...base, tipo: 'subasta', partes: 0n, incautar: pos.garantia, motivo: `subasta del liquidador al ${pct(s.bonus)}, deuda incobrable inevitable` };
    }
    if (s && s.inicio > 0n && BigInt(e.ahoraS) < s.inicio) return { ...base, tipo: 'nada', motivo: 'freno del oráculo: espero a la subasta del liquidador' };
    if ((deuda * lif) / WAD <= valor) return { ...base, tipo: 'liquidar', partes: pos.partes, incautar: 0n, motivo: `liquidable (LTV ${pct(ltv)} > LLTV ${pct(e.lltv)}), por Morpho` };
    return { ...base, tipo: 'liquidar', partes: 0n, incautar: pos.garantia, motivo: `liquidable con deuda incobrable (LTV ${pct(ltv)}), por Morpho` };
  }

  // En la franja de la pre-liquidación.
  const p = e.pre;
  if (p && p.autorizado && deuda * WAD > valor * p.params.preLltv) {
    if (!p.bonus.abierta) return { ...base, tipo: 'abrir', motivo: `en la franja (LTV ${pct(ltv)} > preLLTV ${pct(p.params.preLltv)}): abro la subasta` };
    const bonus = p.bonus.preLIF - WAD;
    const cociente = ((ltv - p.params.preLltv) * WAD) / (e.lltv - p.params.preLltv);
    // Tope de la curva fija para este LTV (el contrato no da más) y el mínimo que tiene sentido esperar.
    const tope = (cociente * (p.params.preLIF2 - p.params.preLIF1)) / WAD + p.params.preLIF1 - WAD;
    const minimo = tope < regla.bonusMinPre ? tope : regla.bonusMinPre;
    if (bonus === 0n || bonus + regla.toleranciaTope < minimo) return { ...base, tipo: 'nada', motivo: `subasta abierta: bonificación ${pct(bonus)}, espero a ${pct(minimo)}${minimo < regla.bonusMinPre ? ' (el tope de la curva para este LTV)' : ''}` };
    const preLCF = (cociente * (p.params.preLCF2 - p.params.preLCF1)) / WAD + p.params.preLCF1;
    const partes = (((pos.partes * preLCF) / WAD) * regla.margenCierre) / 100n;
    if (partes === 0n) return { ...base, tipo: 'nada', motivo: 'deuda demasiado pequeña para pre-liquidar' };
    return { ...base, tipo: 'preliquidar', partes, incautar: 0n, motivo: `pre-liquidación al ${pct(bonus)} (la curva fija daría ${pct(p.params.preLIF2 - WAD)} en el LLTV)` };
  }
  if (p && p.bonus.abierta && deuda * WAD <= valor * p.params.preLltv) return { ...base, tipo: 'cerrar', motivo: 'la posición salió de la franja: cierro su subasta' };
  return { ...base, tipo: 'nada', motivo: `sana (LTV ${pct(ltv)})` };
}

/** Lo que se devolverá aproximadamente con una acción (para la autorización y el saldo del keeper). */
export function aDevolver(accion, mercado, pos, precio, decGarantia, decPrestamo, lif) {
  if (accion.partes > 0n) return aActivosArriba(accion.partes, mercado.prestado, mercado.partesPrestadas);
  // Por garantía: lo que vale la garantía incautada, dividido por la bonificación (como mucho, toda la deuda).
  const v = (valorGarantia(accion.incautar, precio, decGarantia, decPrestamo) * WAD) / lif;
  const deuda = aActivosArriba(pos.partes, mercado.prestado, mercado.partesPrestadas);
  return v < deuda ? v : deuda;
}

/** Los mercados que vigila el keeper (USDC, EURC y la demo), por id. */
export function mercadosKeeper(d, v04, demo) {
  const out = new Map();
  const poner = (clave, prestamo, m, simbolo) => {
    const mp = { prestamo, garantia: m.token, oraculo: m.oraculo, irm: d.irm, lltv: BigInt(m.lltv) };
    const id = idDe(mp);
    if (m.id && m.id.toLowerCase() !== id) throw new Error(`${clave}: el id del despliegue no es el de sus MarketParams`);
    out.set(id, { clave, mp, id, preliq: m.preliq ? m.preliq.toLowerCase() : null, simbolo, decPrestamo: 6, decGarantia: 8 });
  };
  for (const m of d.mercados ?? []) poner(m.valor, d.usdc, m, 'USDC');
  for (const m of v04?.mercadosEurc ?? []) poner(`${m.valor}·EURC`, v04.eurc, m, 'EURC');
  if (demo) poner('DEMO', d.usdc, demo, 'USDC');
  return out;
}

/** Lee registros en ventanas que se parten en dos si el RPC se queja. */
export async function leerRegistros(rpc, filtro, desde, hasta, opciones = {}) {
  // opciones: { ventana, alTramo(logs, hastaBloque), progreso(bloque, hasta) }; un número es la ventana (como antes).
  const {
    ventana = REGLA_KEEPER.ventanaLogs,
    alTramo,
    progreso,
    pausaMs = REGLA_KEEPER.pausaLogsMs,
    esperaLimiteMs = REGLA_KEEPER.esperaLimiteMs,
  } = typeof opciones === 'number' ? { ventana: opciones } : opciones;
  const dormir = (ms) => new Promise((r) => setTimeout(r, ms));
  let limites = 0;
  const out = [];
  let a = desde;
  let v = ventana;
  let seguidas = 0;
  let aviso = Date.now();
  while (a <= hasta) {
    const b = Math.min(hasta, a + v - 1);
    let logs;
    try {
      if (pausaMs && a > desde) await dormir(pausaMs);
      logs = await rpc('eth_getLogs', [{ ...filtro, fromBlock: '0x' + a.toString(16), toBlock: '0x' + b.toString(16) }]);
      limites = 0;
    } catch (e) {
      // Límite de peticiones: no es el tamaño del tramo. Espera y repite el mismo (hasta 10 veces seguidas).
      if (/429|rate limit|too many/i.test(e.message ?? '')) {
        if (++limites > 10) throw e;
        if (progreso) progreso(a, hasta, `el RPC limita peticiones: espero ${Math.round(esperaLimiteMs / 1000)} s`);
        await dormir(esperaLimiteMs);
        continue;
      }
      if (v <= 500) throw e;
      v = Math.floor(v / 2);
      seguidas = 0;
      continue;
    }
    out.push(...logs);
    if (alTramo) await alTramo(logs, b);
    a = b + 1;
    // Tras 8 consultas buenas seguidas, vuelve a probar con una ventana mayor (hasta la de partida).
    if (++seguidas >= 8 && v < ventana) {
      v = Math.min(ventana, v * 2);
      seguidas = 0;
    }
    if (progreso && Date.now() - aviso >= 10_000) {
      aviso = Date.now();
      progreso(a, hasta);
    }
  }
  return out;
}

/** Bloque en que se desplegó la plataforma (el primer recibo del envío de PlataformaArc.s.sol): antes no hay préstamos. */
export function bloqueDePlataforma(envio) {
  const bloques = (envio?.receipts ?? []).map((r) => Number(r.blockNumber)).filter((n) => Number.isFinite(n) && n > 0);
  return bloques.length ? Math.min(...bloques) : undefined;
}
