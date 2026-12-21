/**
 * Mercado de demostración (v0.6, SOLO TESTNET): mueve el precio manual de tDEMO para ver las subastas holandesas y el
 * keeper en marcha cuando se quiera. Firma la cuenta de despliegue (.env), que es la dueña de la fuente manual y la de
 * la posición de demostración (1 tDEMO de garantía, 5,6 USDC de deuda, pre-liquidación autorizada).
 *
 *   node scripts/demo.mjs                 → estado: precio, oráculo, subastas y la posición
 *   node scripts/demo.mjs bajar 4.5       → baja el precio un 4,5 %: la posición entra en la franja y el keeper abre la
 *                                           subasta de pre-liquidación y pre-liquida al minuto, cuando la bonificación
 *                                           llega al 1 % (con un 3 % el tope de la curva es el 0,23 % y pre-liquida ahí)
 *   node scripts/demo.mjs bajar 15        → caída brusca: freno de 2 min, luego 3 min de subasta del liquidador
 *   node scripts/demo.mjs precio 10       → fija el precio (en dólares)
 *   node scripts/demo.mjs reset           → vuelve a 10 $ y rehace la posición (1 tDEMO, 5,6 USDC de deuda)
 *   node scripts/demo.mjs seguir [min]    → llama a actualizar() cada 20 s y enseña cómo va (por defecto 10 min)
 * Tras bajar, subir, precio o reset, se queda siguiendo hasta que la posición cambie (o 10 min).
 */
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

import { ARC_TESTNET, RAIZ, leerEnv } from './lib/env.mjs';
import { clienteRpc, cuentaArc, motivoRevert, selector, usdcNativo } from './lib/evm.mjs';
import { MAX, WAD, aActivosArriba, dir, leerBonusPre, leerBonusSubasta, leerConsulta, leerMercado, leerPosicion, llamar, palabra, palabras, pct, valorGarantia } from './lib/keeper.mjs';

const RUTA_DEMO = join(RAIZ, 'deployments', 'arc-testnet-demo.json');
const RUTA_KEEPER = join(RAIZ, 'deployments', 'keeper-estado.json');
const vistas = new Set();
let primeraLectura = true;
const hora = () => new Date().toLocaleTimeString('es-ES', { timeZone: 'Europe/Madrid', hour12: false });
const log = (t) => console.log(`${hora()} ${t}`);
const enlace = (h) => `${ARC_TESTNET.explorador}/tx/${h}`;
const usd = (p18) => `${(Number(p18 / 10n ** 14n) / 1e4).toFixed(2)} $`;
const fmt6 = (v) => (Number(v) / 1e6).toFixed(4);
const fmt8 = (v) => (Number(v) / 1e8).toFixed(4);
const pausa = (ms) => new Promise((r) => setTimeout(r, ms));

const SEL_FIJAR = selector('fijar(uint256)');
const SEL_PRECIO = selector('precio18()');
const SEL_SUPPLY_COL = selector('supplyCollateral((address,address,address,address,uint256),uint256,address,bytes)');
const SEL_BORROW = selector('borrow((address,address,address,address,uint256),uint256,uint256,address,address)');
const SEL_REPAY = selector('repay((address,address,address,address,uint256),uint256,uint256,address,bytes)');
const SEL_SET_AUTH = selector('setAuthorization(address,bool)');
const SEL_APPROVE = selector('approve(address,uint256)');
const GARANTIA = 100_000_000n;
const DEUDA = 5_600_000n;

if (!existsSync(RUTA_DEMO)) {
  console.error('✗ No hay deployments/arc-testnet-demo.json: despliega antes la demo (bash scripts/desplegar-demo.sh --enviar)');
  process.exit(1);
}
const demo = JSON.parse(readFileSync(RUTA_DEMO, 'utf8'));
const d = JSON.parse(readFileSync(join(RAIZ, 'deployments', 'arc-testnet.json'), 'utf8'));
const vars = leerEnv();
const arc = clienteRpc(vars.ARC_RPC || ARC_TESTNET.rpc);
const cuenta = cuentaArc({ rpc: arc, chainId: ARC_TESTNET.chainId, claveHex: vars.ARC_CLAVE });
if (cuenta.direccion !== demo.prestatario.toLowerCase()) {
  console.error('✗ La clave de .env no es la cuenta de la demo');
  process.exit(1);
}
const mp = { prestamo: d.usdc, garantia: demo.token, oraculo: demo.oraculo, irm: d.irm, lltv: BigInt(demo.lltv) };
const tuplaHex = dir(mp.prestamo) + dir(mp.garantia) + dir(mp.oraculo) + dir(mp.irm) + palabra(mp.lltv);
const yo = cuenta.direccion;
const leer = async (to, data) => arc('eth_call', [{ to, data }, 'latest']);

async function enviar(to, data, que) {
  try {
    await arc('eth_call', [{ from: yo, to, data }, 'latest']);
  } catch (e) {
    throw new Error(`${que}: fallaría (${motivoRevert(e.datos) ?? e.message})`);
  }
  const r = await cuenta.enviar({ to, data });
  if (!r.ok) throw new Error(`${que}: falló (${enlace(r.hash)})`);
  log(`✓ ${que} · ${enlace(r.hash)}`);
  return r;
}

async function estado() {
  const [p18, consulta, mercado, pos, bonusPre, subasta] = await Promise.all([
    leer(demo.fuente, '0x' + SEL_PRECIO).then((h) => palabras(h)[0]),
    leer(demo.oraculo, llamar.consultar()).then(leerConsulta),
    leer(d.morpho, llamar.market(demo.id)).then(leerMercado),
    leer(d.morpho, llamar.position(demo.id, yo)).then(leerPosicion),
    leer(demo.preliq, llamar.bonusPre(yo)).then(leerBonusPre),
    leer(d.liquidador, llamar.bonusSubasta(mp)).then(leerBonusSubasta),
  ]);
  const deuda = aActivosArriba(pos.partes, mercado.prestado, mercado.partesPrestadas);
  const valor = valorGarantia(pos.garantia, consulta.precio || p18, 8, 6);
  const ltv = valor > 0n ? (deuda * WAD) / valor : MAX;
  const ahora = BigInt(Math.floor(Date.now() / 1000));
  let oraculo = consulta.lectura === 0 ? `precio ${usd(consulta.precio)}` : 'sin precio';
  if (consulta.frenoHasta > ahora) oraculo += ` · FRENO hasta las ${new Date(Number(consulta.frenoHasta) * 1000).toLocaleTimeString('es-ES', { timeZone: 'Europe/Madrid' })}`;
  if (subasta.inicio > 0n && ahora >= subasta.inicio && ahora < subasta.fin) oraculo += ` · SUBASTA DEL LIQUIDADOR abierta: bonificación ${pct(subasta.bonus)} (Morpho daría ${pct(subasta.bonusMaximo)})`;
  else if (subasta.inicio > ahora) oraculo += ` · subasta del liquidador desde las ${new Date(Number(subasta.inicio) * 1000).toLocaleTimeString('es-ES', { timeZone: 'Europe/Madrid' })}`;
  const franja = ltv > BigInt(demo.preLltv) && ltv <= BigInt(demo.lltv) ? ' · EN LA FRANJA' : ltv > BigInt(demo.lltv) ? ' · LIQUIDABLE' : '';
  const pre = bonusPre.abierta ? ` · SUBASTA DE PRE-LIQUIDACIÓN abierta: bonificación ${pct(bonusPre.preLIF - WAD)}` : '';
  log(`Fuente ${usd(p18)} · ${oraculo}`);
  log(`Posición: ${fmt8(pos.garantia)} tDEMO · deuda ${fmt6(deuda)} USDC · LTV ${ltv === MAX ? '—' : pct(ltv)} (franja ${pct(BigInt(demo.preLltv))}–${pct(BigInt(demo.lltv))})${franja}${pre}`);
  if (existsSync(RUTA_KEEPER)) {
    const k = JSON.parse(readFileSync(RUTA_KEEPER, 'utf8'));
    // Cada acción del keeper, una vez. Las de antes de esta orden solo se enseñan con «estado».
    for (const h of (k.hechas ?? []).filter((x) => x.mercado === 'DEMO').slice(-3)) {
      if (vistas.has(h.hash)) continue;
      vistas.add(h.hash);
      if (!primeraLectura || !orden || orden === 'estado') log(`  keeper: ${h.motivo} · ${enlace(h.hash)}`);
    }
  }
  primeraLectura = false;
  return { p18, deuda, pos, consulta };
}

async function fijar(p18) {
  await enviar(demo.fuente, '0x' + SEL_FIJAR + palabra(p18), `precio de tDEMO a ${usd(p18)}`);
  await enviar(demo.oraculo, llamar.actualizar(), 'actualizar() del oráculo');
}

async function seguir(minutos = 10, hastaCambio = true) {
  const inicial = await estado();
  const fin = Date.now() + minutos * 60_000;
  while (Date.now() < fin) {
    await pausa(20_000);
    try {
      await cuenta.enviar({ to: demo.oraculo, data: llamar.actualizar() });
    } catch {
      /* sin precio nuevo: no pasa nada */
    }
    const e = await estado();
    if (hastaCambio && (e.deuda < inicial.deuda || e.pos.garantia < inicial.pos.garantia)) {
      log('✓ La posición ha cambiado: el keeper ya ha actuado. Mírala en la web (Mercados → H10X Demo, y «Recent auctions»).');
      return;
    }
  }
  log('Fin del seguimiento.');
}

async function reset() {
  await fijar(BigInt(demo.precioInicial));
  log('Si el salto era de más del 5 %, el oráculo frena: sigo hasta que acepte el precio (unos 5 min)…');
  const fin = Date.now() + 8 * 60_000;
  for (;;) {
    const c = leerConsulta(await leer(demo.oraculo, llamar.consultar()));
    let ok = false;
    try {
      await leer(demo.oraculo, '0x' + selector('price()'));
      ok = c.frenoHasta === 0n;
    } catch {
      ok = false;
    }
    if (ok) break;
    if (Date.now() > fin) throw new Error('el oráculo sigue sin aceptar el precio: vuelve a probar en unos minutos');
    await pausa(20_000);
    await cuenta.enviar({ to: demo.oraculo, data: llamar.actualizar() }).catch(() => undefined);
  }
  // Garantía y deuda de nuevo a 1 tDEMO y 5,6 USDC, y la pre-liquidación autorizada.
  const [mercado, pos] = await Promise.all([leer(d.morpho, llamar.market(demo.id)).then(leerMercado), leer(d.morpho, llamar.position(demo.id, yo)).then(leerPosicion)]);
  if (pos.garantia < GARANTIA) {
    const falta = GARANTIA - pos.garantia;
    await enviar(demo.token, '0x' + SEL_APPROVE + dir(d.morpho) + palabra(falta), 'autorizar tDEMO');
    await enviar(d.morpho, '0x' + SEL_SUPPLY_COL + tuplaHex + palabra(falta) + dir(yo) + palabra(32 * 8) + palabra(0), `depositar ${fmt8(falta)} tDEMO`);
  }
  const deuda = aActivosArriba(pos.partes, mercado.prestado, mercado.partesPrestadas);
  if (deuda < DEUDA) await enviar(d.morpho, '0x' + SEL_BORROW + tuplaHex + palabra(DEUDA - deuda) + palabra(0) + dir(yo) + dir(yo), `pedir ${fmt6(DEUDA - deuda)} USDC`);
  else if (deuda > DEUDA + 1000n) {
    const devolver = deuda - DEUDA;
    await enviar(d.usdc, '0x' + SEL_APPROVE + dir(d.morpho) + palabra(devolver), 'autorizar USDC');
    await enviar(d.morpho, '0x' + SEL_REPAY + tuplaHex + palabra(devolver) + palabra(0) + dir(yo) + palabra(32 * 9) + palabra(0), `devolver ${fmt6(devolver)} USDC`);
  }
  const aut = palabras(await leer(d.morpho, llamar.isAuthorized(yo, demo.preliq)))[0] === 1n;
  if (!aut) await enviar(d.morpho, '0x' + SEL_SET_AUTH + dir(demo.preliq) + palabra(1), 'autorizar la pre-liquidación');
  await estado();
}

const [orden = 'estado', arg] = process.argv.slice(2);
try {
  log(`Demo · cuenta ${yo} (${usdcNativo(await cuenta.saldo())} USDC) · mercado ${demo.id}`);
  if (orden === 'estado') await estado();
  else if (orden === 'bajar' || orden === 'subir') {
    const p = Number(arg);
    if (!(p > 0 && p < 90)) throw new Error('Uso: node scripts/demo.mjs bajar 4.5   (porcentaje entre 0 y 90)');
    const actual = palabras(await leer(demo.fuente, '0x' + SEL_PRECIO))[0];
    const factor = BigInt(Math.round((orden === 'bajar' ? 100 - p : 100 + p) * 100));
    await fijar((actual * factor) / 10_000n);
    if (orden === 'bajar' && p > 5) log(`Caída de más del 5 %: el oráculo frena 2 min y luego abre 3 min la subasta del liquidador.`);
    await seguir(10);
  } else if (orden === 'precio') {
    const v = Number(arg);
    if (!(v > 0 && v < 1e6)) throw new Error('Uso: node scripts/demo.mjs precio 10');
    await fijar(BigInt(Math.round(v * 1e4)) * 10n ** 14n);
    await seguir(10);
  } else if (orden === 'reset') await reset();
  else if (orden === 'seguir') await seguir(Number(arg) || 10, false);
  else throw new Error('Órdenes: estado | bajar <pct> | subir <pct> | precio <usd> | reset | seguir [min]');
} catch (e) {
  console.error(`✗ ${e instanceof Error ? e.message : e}`);
  process.exit(1);
}
