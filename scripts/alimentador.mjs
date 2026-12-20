/**
 * Alimentador de precios de H10X Lend en Arc TESTNET. Cada 30 segundos, solo en sesión regular de la bolsa de Nueva
 * York:
 *  1. lee el precio de cada valor en Chainlink (Arbitrum) y en el oráculo de SODAX, fuera de la cadena (gratis);
 *  2. junta en una sola transacción por pizarra los precios que se han movido un 0,2 % desde lo último publicado, o
 *     que llevan 10 minutos sin publicarse (pizarra Chainlink y pizarra SODAX);
 *  3. llama a actualizar() de los oráculos que lo necesitan, todos en una transacción por el Actualizador (iniciar la
 *     media, poner o seguir un freno, acabarlo y que la media no se quede atrás: scripts/lib/alimentador.mjs).
 * El estado de los oráculos lo lee de la Lente, en una sola llamada gratuita. Fuera de horario no escribe nada: los
 * precios caducan a los 15 minutos y los mercados quedan cerrados hasta la apertura.
 * Usa solo la cuenta del alimentador (.env.alimentador), que no puede más que publicar en sus pizarras; el gas lo paga
 * en USDC de Arc.
 *
 *   node scripts/alimentador.mjs                    → el bucle (lo lanza harc-alimentador.service)
 *   node scripts/alimentador.mjs --simular          → una vuelta que lee y dice qué haría, sin escribir (aunque esté cerrada)
 *   node scripts/alimentador.mjs --una-vez          → una vuelta escribiendo (solo con la bolsa abierta)
 *   node scripts/alimentador.mjs --probar-firma     → una transacción de 0 USDC a sí misma, para comprobar la firma
 */
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

import {
  REGLA,
  RPC_ARBITRUM,
  chainlinkValido,
  difBps,
  entradaPizarra,
  estadoBolsa,
  estadoDeLente,
  inicioSesion,
  leerChainlink,
  leerSodax,
  motivoActualizar,
  motivoPublicar,
  usd18,
} from './lib/alimentador.mjs';
import { ARC_TESTNET, RAIZ, RUTA_ENV_ALIMENTADOR, leerEnv } from './lib/env.mjs';
import {
  clienteRpc,
  cuentaArc,
  decodificarDosListas,
  decodificarLista,
  llamadaConLista,
  llamadaDireccionYLista,
  selector,
  usdcNativo,
} from './lib/evm.mjs';
import { direccionDeClave } from './lib/direccion.mjs';

const RUTA_DESPLIEGUE = join(RAIZ, 'deployments', 'arc-testnet.json');
const RUTA_FUENTES = join(RAIZ, 'deployments', 'alimentador-fuentes.json');
const RUTA_V04 = join(RAIZ, 'deployments', 'arc-testnet-v04.json');
/** v0.4: el euro se publica si el feed de Chainlink (en Arbitrum) tiene como mucho esto. */
const MAX_EDAD_EURO_S = 24 * 3600;
const EURO = 'EUR/USD';

const args = new Set(process.argv.slice(2));
const SIMULAR = args.has('--simular');
const PROBAR_FIRMA = args.has('--probar-firma');
const UNA_VEZ = args.has('--una-vez') || SIMULAR;

const hora = (s) => (s ? new Date(s * 1000) : new Date()).toLocaleTimeString('es-ES', { timeZone: 'Europe/Madrid', hour12: false });
const log = (texto) => console.log(`[${hora()}] ${texto}`);
const dormir = (ms) => new Promise((r) => setTimeout(r, ms));
const NOMBRE = { chainlink: 'Chainlink', sodax: 'SODAX' };
const enlace = (hash) => `${ARC_TESTNET.explorador}/tx/${hash}`;

async function main() {
  const vars = leerEnv(RUTA_ENV_ALIMENTADOR);
  if (!vars.ARC_CLAVE || !/^0x[0-9a-fA-F]{40}$/.test(vars.ARC_CUENTA ?? '')) throw new Error('.env.alimentador incompleto');
  if (direccionDeClave(vars.ARC_CLAVE) !== vars.ARC_CUENTA.toLowerCase()) throw new Error('.env.alimentador: la clave no corresponde a la dirección');
  const arc = clienteRpc(vars.ARC_RPC || ARC_TESTNET.rpc);
  if (Number(await arc('eth_chainId')) !== ARC_TESTNET.chainId) throw new Error('El RPC no es Arc testnet');
  const cuenta = cuentaArc({ rpc: arc, chainId: ARC_TESTNET.chainId, claveHex: vars.ARC_CLAVE, maxGwei: REGLA.maxGwei });

  if (PROBAR_FIRMA) {
    const saldo = await cuenta.saldo();
    log(`Alimentador ${cuenta.direccion} · ${usdcNativo(saldo)} USDC. Envío 0 USDC a sí mismo…`);
    const r = await cuenta.enviar({ to: cuenta.direccion, value: 0n });
    if (!r.ok) throw new Error(`la transacción se minó pero falló: ${enlace(r.hash)}`);
    log(`✓ Firma correcta: bloque ${r.bloque}, ${r.gas} de gas, ${usdcNativo(r.coste)} USDC · ${enlace(r.hash)}`);
    return;
  }

  if (!existsSync(RUTA_DESPLIEGUE)) throw new Error('No hay deployments/arc-testnet.json: despliega antes la plataforma');
  if (!existsSync(RUTA_FUENTES)) throw new Error('Faltan las fuentes. Ejecuta antes: node scripts/alimentador-fuentes.mjs');
  const d = JSON.parse(readFileSync(RUTA_DESPLIEGUE, 'utf8'));
  const fuentes = JSON.parse(readFileSync(RUTA_FUENTES, 'utf8')).fuentes;
  if (d.alimentador.toLowerCase() !== cuenta.direccion) throw new Error('La cuenta de .env.alimentador no es el alimentador del despliegue');
  const rpcArbitrum = vars.ARC_RPC_ARBITRUM || RPC_ARBITRUM;
  const pizarras = { chainlink: d.pizarraChainlink, sodax: d.pizarraSodax };
  for (const [nombre, p] of Object.entries(pizarras)) {
    const owner = '0x' + (await arc('eth_call', [{ to: p, data: '0x' + selector('OWNER()') }, 'latest'])).slice(-40);
    if (owner.toLowerCase() !== cuenta.direccion) throw new Error(`La pizarra ${NOMBRE[nombre]} no es de este alimentador`);
  }
  const mercados = d.mercados.map((m) => ({ valor: m.valor, indice: m.indice, idMercado: m.id, oraculo: m.oraculo }));
  // v0.4: los mercados en EURC usan los precios de las mismas acciones (divididos por el euro): no se publican aparte,
  // pero sus oráculos también necesitan actualizar(). El euro lo publica el alimentador si la v0.4 lo lee de la pizarra.
  const v04 = existsSync(RUTA_V04) ? JSON.parse(readFileSync(RUTA_V04, 'utf8')) : null;
  const oraculos = [
    ...mercados.map((m) => ({ ...m, clave: m.valor, eurc: false })),
    ...(v04?.mercadosEurc ?? []).map((m) => ({ valor: m.valor, indice: m.indice, idMercado: m.id, oraculo: m.oraculo, clave: `${m.valor}·EURC`, eurc: true })),
  ];
  const fxEuro = v04 && v04.tipoFuenteEuro === 'pizarra' ? JSON.parse(readFileSync(RUTA_FUENTES, 'utf8')).fx?.[EURO] ?? null : null;
  const euro = fxEuro?.chainlink ? { valor: EURO, indice: v04.indiceEuro, ...fxEuro.chainlink } : null;
  if (v04?.tipoFuenteEuro === 'pizarra' && !euro) log(`AVISO: la v0.4 lee el euro de la pizarra pero no hay feed ${EURO} en alimentador-fuentes.json. Ejecuta: node scripts/alimentador-fuentes.mjs`);
  log(`Alimentador ${cuenta.direccion} · ${mercados.length} mercados (${mercados.map((m) => m.valor).join(', ')})${oraculos.length > mercados.length ? ` + ${oraculos.length - mercados.length} en EURC${euro ? ` y ${EURO} en el índice ${euro.indice}` : ''}` : ''} · ${SIMULAR ? 'SIMULACIÓN (no escribe)' : UNA_VEZ ? 'una vuelta' : 'en bucle'}`);

  // Lo último publicado en cada pizarra, leído de la red al arrancar.
  const publicado = { chainlink: new Map(), sodax: new Map() };
  const conEuro = euro ? [...mercados, euro] : mercados;
  for (const nombre of ['chainlink', 'sodax']) {
    const lista = nombre === 'chainlink' ? conEuro : mercados;
    const [precios, fechas] = decodificarDosListas(await arc('eth_call', [{ to: pizarras[nombre], data: llamadaConLista('leerVarios(uint256[])', lista.map((m) => m.indice)) }, 'latest']));
    for (const [k, m] of lista.entries()) {
      publicado[nombre].set(m.indice, precios[k] > 0n ? { precio18: precios[k], fecha: Number(fechas[k]) } : null);
    }
  }

  const pedir = (u, i) => fetch(u, { ...i, signal: AbortSignal.timeout(15_000) });

  /** Estado de todos los oráculos en una llamada a la Lente (gratis). */
  async function estados() {
    const datos = decodificarLista(
      await arc('eth_call', [{ to: d.lente, data: llamadaDireccionYLista('mercados(address,bytes32[])', d.morpho, oraculos.map((m) => m.idMercado)) }, 'latest']),
    );
    return new Map(oraculos.map((m, k) => [m.clave, estadoDeLente(datos, k)]));
  }

  async function escribir(to, data, que) {
    const r = await cuenta.enviar({ to, data });
    if (!r.ok) throw new Error(`${que}: la transacción se minó pero falló (${enlace(r.hash)})`);
    return r;
  }

  // Un mismo error seguido se registra la primera vez y luego cada 10 minutos, para no llenar el registro.
  const avisos = new Map();
  function avisar(clave, texto) {
    const ahora = Math.floor(Date.now() / 1000);
    const previo = avisos.get(clave);
    if (previo && previo.texto === texto && ahora - previo.fecha < 600) return;
    avisos.set(clave, { texto, fecha: ahora });
    log(previo?.texto === texto ? `${texto} (sigue)` : texto);
  }
  const avisoChainlinkViejo = new Map();
  const ultimaActualizacion = new Map();
  const reintentoFreno = new Map();
  const frenoVisto = new Map();
  let abiertaAntes = null;
  let ultimoAvisoCerrada = 0;
  let ultimoSaldo = 0;
  let sinUsdc = false;
  let gastado = 0n;

  async function vuelta() {
    const ahora = Math.floor(Date.now() / 1000);
    const bolsa = estadoBolsa(new Date());
    if (bolsa.fueraDeCalendario && ahora - ultimoAvisoCerrada > 3600) log('AVISO: el calendario de festivos de la NYSE no cubre esta fecha; actualízalo en scripts/lib/alimentador.mjs');
    if (!bolsa.abierta && !SIMULAR) {
      if (abiertaAntes !== false || ahora - ultimoAvisoCerrada >= 3600) {
        log(`Bolsa cerrada (${bolsa.motivo}): no se publica nada.`);
        ultimoAvisoCerrada = ahora;
      }
      abiertaAntes = false;
      return;
    }
    if (SIMULAR && !bolsa.abierta) log(`Bolsa cerrada (${bolsa.motivo}): en el bucle no publicaría nada; la simulación sigue para enseñar las fuentes.`);
    if (abiertaAntes === false) {
      log(`Bolsa abierta: empieza a publicar.${gastado ? ` (gas de la sesión anterior: ${usdcNativo(gastado)} USDC)` : ''}`);
      gastado = 0n;
    }
    abiertaAntes = bolsa.abierta;

    if (ahora - ultimoSaldo >= 600) {
      ultimoSaldo = ahora;
      const saldo = await cuenta.saldo().catch(() => null);
      if (saldo !== null) {
        const usdc = Number(saldo / 10n ** 12n) / 1e6;
        sinUsdc = usdc < REGLA.usdcMinimo;
        if (SIMULAR || usdc < REGLA.usdcAviso) log(`${usdc < REGLA.usdcAviso ? 'AVISO: al alimentador le quedan' : 'Saldo del alimentador:'} ${usdc.toFixed(4)} USDC. Recarga: node scripts/alimentador-recargar.mjs 5 (o 20 en ${ARC_TESTNET.grifo} a ${cuenta.direccion})`);
        if (sinUsdc && !SIMULAR) log('Sin USDC suficiente para el gas: no escribe hasta que lo recargues.');
      }
    }

    // 1. Estado de los oráculos (de la vuelta anterior) y avisos de freno.
    const estado = await estados().catch((e) => (avisar('lente', `Lente: ${e instanceof Error ? e.message : e}`), null));
    if (estado) {
      avisos.delete('lente');
      for (const m of oraculos) {
        const e = estado.get(m.clave);
        if (!e) continue;
        const antes = frenoVisto.get(m.clave) ?? 0n;
        if (e.ventanaInicio !== antes) {
          if (e.ventanaInicio !== 0n) log(`${m.clave}: FRENO hasta las ${hora(Number(e.ventanaInicio))} y exclusiva de la subasta hasta las ${hora(Number(e.ventanaFin))}`);
          else if (antes !== 0n) log(`${m.clave}: freno quitado`);
          frenoVisto.set(m.clave, e.ventanaInicio);
        }
      }
    }

    // 2. Precios de las fuentes, fuera de la cadena (todas a la vez).
    const lecturas = await Promise.all(
      mercados.map(async (m) => {
        const f = fuentes[m.valor];
        let cl = null;
        let so = null;
        if (f?.chainlink) cl = await leerChainlink(pedir, rpcArbitrum, f.chainlink.proxy, f.chainlink.decimales, ahora).catch((e) => (avisar(`${m.valor}:cl`, `${m.valor} ${e.message}`), null));
        if (f?.sodax) so = await leerSodax(pedir, f.sodax.simbolo, ahora).catch((e) => (avisar(`${m.valor}:so`, `${m.valor} ${e.message}`), null));
        if (cl) avisos.delete(`${m.valor}:cl`);
        if (so) avisos.delete(`${m.valor}:so`);
        return { m, f, cl, so };
      }),
    );

    // 2b. v0.4: el euro (Chainlink EUR/USD en Arbitrum), si la v0.4 lo lee de la pizarra.
    let lecturaEuro = null;
    if (euro) {
      lecturaEuro = await leerChainlink(pedir, rpcArbitrum, euro.proxy, euro.decimales, ahora).catch((e) => (avisar('euro', `${EURO} ${e.message}`), null));
      if (lecturaEuro) avisos.delete('euro');
      if (lecturaEuro && ahora - lecturaEuro.fechaFuente > MAX_EDAD_EURO_S) {
        avisar('euro:viejo', `${EURO} de Chainlink tiene ${Math.round((ahora - lecturaEuro.fechaFuente) / 3600)} h: no se publica (los mercados en EURC se quedan sin precio)`);
        lecturaEuro = null;
      }
    }

    // 3. Qué publicar en cada pizarra.
    const lotes = { chainlink: [], sodax: [] };
    if (lecturaEuro) {
      const motivo = motivoPublicar(publicado.chainlink.get(euro.indice) ?? null, lecturaEuro.precio18, ahora);
      if (motivo) lotes.chainlink.push({ m: euro, precio18: lecturaEuro.precio18, motivo });
      else if (SIMULAR) log(`${EURO} $${usd18(lecturaEuro.precio18)}: no hace falta publicar`);
    }
    for (const { m, f, cl: clLeido, so } of lecturas) {
      const cl = chainlinkValido(clLeido, so, inicioSesion(new Date(ahora * 1000)));
      if (clLeido && !cl && (SIMULAR || ahora - (avisoChainlinkViejo.get(m.valor) ?? 0) >= 1800)) {
        avisoChainlinkViejo.set(m.valor, ahora);
        log(`${m.valor} Chainlink $${usd18(clLeido.precio18)} es de una sesión anterior y SODAX no lo confirma: no se usa hasta que se actualice`);
      }
      if (cl && so && difBps(cl.precio18, so.precio18) > REGLA.avisoDesacuerdoBps) {
        avisar(`${m.valor}:desacuerdo`, `AVISO ${m.valor}: Chainlink $${usd18(cl.precio18)} y SODAX $${usd18(so.precio18)} se separan un ${(Number(difBps(cl.precio18, so.precio18)) / 100).toFixed(2)} % (el oráculo pausa los préstamos por encima del 1,5 %)`);
      }
      for (const [nombre, lectura, configurada] of [['chainlink', cl, f?.chainlink], ['sodax', so, f?.sodax]]) {
        if (!lectura) {
          if (SIMULAR) log(`${m.valor} ${NOMBRE[nombre]}: ${configurada ? 'sin precio válido ahora' : 'sin feed (no se usa)'}`);
          continue;
        }
        const motivo = motivoPublicar(publicado[nombre].get(m.indice) ?? null, lectura.precio18, ahora);
        if (motivo) lotes[nombre].push({ m, precio18: lectura.precio18, motivo });
        else if (SIMULAR) log(`${m.valor} ${NOMBRE[nombre]} $${usd18(lectura.precio18)}: no hace falta publicar`);
      }
    }

    // 4. Publicar: una transacción por pizarra.
    const conPrecioNuevo = new Set();
    for (const nombre of ['chainlink', 'sodax']) {
      const lote = lotes[nombre];
      if (!lote.length) continue;
      const resumen = lote.length <= 4 ? lote.map((x) => `${x.m.valor} $${usd18(x.precio18)} (${x.motivo})`).join(', ') : `${lote.length} precios (${resumenMotivos(lote.map((x) => x.motivo))})`;
      if (SIMULAR) {
        log(`${NOMBRE[nombre]}: publicaría ${resumen}`);
        continue;
      }
      if (sinUsdc) continue;
      try {
        const r = await escribir(pizarras[nombre], llamadaConLista('publicar(uint256[])', lote.map((x) => entradaPizarra(x.m.indice, x.precio18))), 'publicar');
        gastado += r.coste;
        for (const x of lote) {
          publicado[nombre].set(x.m.indice, { precio18: x.precio18, fecha: ahora });
          conPrecioNuevo.add(x.m.valor);
        }
        avisos.delete(`${nombre}:publicar`);
        log(`${NOMBRE[nombre]} ✓ ${resumen} · ${usdcNativo(r.coste)} USDC`);
      } catch (e) {
        avisar(`${nombre}:publicar`, `${NOMBRE[nombre]}: no se pudo publicar: ${e instanceof Error ? e.message : e}`);
      }
    }

    // 5. actualizar() de los oráculos que lo necesitan, en una transacción.
    if (!estado) return;
    const elegidos = [];
    const enLote = (v) => conPrecioNuevo.has(v) || (SIMULAR && [...lotes.chainlink, ...lotes.sodax].some((x) => x.m.valor === v));
    for (const m of oraculos) {
      const e = estado.get(m.clave);
      if (!e) continue;
      const motivo = motivoActualizar(e, {
        publicado: enLote(m.valor) || (m.eurc && enLote(EURO)),
        ahoraS: ahora,
        ultimaS: ultimaActualizacion.get(m.clave) ?? 0,
        ultimoReintentoFrenoS: reintentoFreno.get(m.clave) ?? 0,
      });
      if (motivo) elegidos.push({ m, motivo });
    }
    if (!elegidos.length) {
      if (SIMULAR) log('actualizar(): ningún oráculo lo necesita ahora (sin precio válido en las pizarras, actualizar() no hace nada)');
      return;
    }
    const resumen = elegidos.map((x) => `${x.m.clave} (${x.motivo})`).join(', ');
    if (SIMULAR) {
      log(`actualizar(): llamaría a ${resumen}`);
      return;
    }
    if (sinUsdc) return;
    try {
      const datos = llamadaConLista('actualizar(address[])', elegidos.map((x) => x.m.oraculo));
      // Primero en seco (gratis): cuántos fallarían. El Actualizador sigue con los demás si uno falla.
      const fallidos = Number(BigInt(await arc('eth_call', [{ from: cuenta.direccion, to: d.actualizador, data: datos }, 'latest'])));
      const r = await escribir(d.actualizador, datos, 'actualizar');
      gastado += r.coste;
      for (const x of elegidos) {
        ultimaActualizacion.set(x.m.clave, ahora);
        if (x.motivo.startsWith('fin del freno')) reintentoFreno.set(x.m.clave, ahora);
      }
      avisos.delete('actualizar');
      log(`actualizar() ✓ ${resumen} · ${usdcNativo(r.coste)} USDC${fallidos ? ` · ¡${fallidos} fallidos!` : ''}`);
    } catch (e) {
      avisar('actualizar', `actualizar(): ${e instanceof Error ? e.message : e}`);
    }
  }

  let parar = false;
  for (const s of ['SIGTERM', 'SIGINT']) {
    process.on(s, () => {
      parar = true;
      log('Parando…');
    });
  }
  while (!parar) {
    const inicio = Date.now();
    try {
      await vuelta();
    } catch (e) {
      avisar('vuelta', `Error en la vuelta: ${e instanceof Error ? e.message : e}`);
    }
    if (UNA_VEZ) break;
    const espera = REGLA.cadaMs - (Date.now() - inicio);
    for (let t = 0; t < espera && !parar; t += 1000) await dormir(Math.min(1000, espera - t));
  }
}

/** «latido: 9, movimiento: 2» a partir de los motivos de publicación. */
function resumenMotivos(motivos) {
  const cuenta = new Map();
  for (const m of motivos) {
    const tipo = m.split(' ')[0];
    cuenta.set(tipo, (cuenta.get(tipo) ?? 0) + 1);
  }
  return [...cuenta].map(([t, n]) => `${t}: ${n}`).join(', ');
}

main().catch((e) => {
  console.error(`✗ ${e instanceof Error ? e.message : String(e)}`);
  process.exit(1);
});
