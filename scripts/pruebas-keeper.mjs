/**
 * Pruebas sin red del keeper de liquidaciones (v0.6): reglas de cada caso de la demo, cuentas como las de Morpho y
 * codificación de las llamadas. node scripts/pruebas-keeper.mjs
 */
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

import { RAIZ } from './lib/env.mjs';
import { REGLA_KEEPER, WAD, aActivosArriba, aDevolver, bloqueDePlataforma, decidir, deBorrow, EVENTO_BORROW, idDe, leerBonusPre, leerParamsPre, leerRegistros, lifDe, llamar, mercadosKeeper, palabra, valorGarantia } from './lib/keeper.mjs';

const E16 = 10n ** 16n;
// La posición de la demo: 1 tDEMO (8 decimales) de garantía, 5,6 USDC de deuda, mercado con 7 USDC.
const mercado = { depositado: 7_000_000n, partesDepositadas: 7_000_000n * 1_000_000n, prestado: 5_600_000n, partesPrestadas: 5_600_000n * 1_000_000n };
const pos = { partesDeposito: 0n, partes: 5_600_000n * 1_000_000n, garantia: 100_000_000n };
const params = { preLltv: 575n * E16 / 10n, preLCF1: 10n * E16, preLCF2: 50n * E16, preLIF1: WAD, preLIF2: 105n * E16, oraculo: '0x' + '11'.repeat(20) };
const LLTV = 625n * E16 / 10n;
const ahoraS = 1_800_000_000;
const caso = (precio, extra = {}) =>
  decidir({ mercado, pos, precio: precio * E16, lectura: 0, decGarantia: 8, decPrestamo: 6, lltv: LLTV, pre: { params, autorizado: true, bonus: { preLIF: WAD, desde: 0n, abierta: false } }, subasta: { bonus: 0n, bonusMaximo: 0n, inicio: 0n, fin: 0n }, ahoraS, ...extra });

// Cuentas
assert.equal(valorGarantia(100_000_000n, 10n * WAD, 8, 6), 10_000_000n, '1 tDEMO a 10 $ = 10 USDC');
assert.equal(aActivosArriba(pos.partes, mercado.prestado, mercado.partesPrestadas), 5_600_000n);
assert.equal(lifDe(LLTV), 1126760563380281690n, 'LIF de Morpho con LLTV 62,5 %');
assert.equal(lifDe(5n * 10n ** 17n), 115n * 10n ** 16n, 'con LLTV 50 %, el tope del 15 %');

// Sana, en la franja (abrir), subasta abierta esperando y pre-liquidar
assert.equal(caso(1000n).tipo, 'nada');
assert.match(caso(1000n).motivo, /sana/);
assert.equal(caso(970n).tipo, 'abrir', 'una bajada del 3 % la mete en la franja');
const abierta = (preLIF) => ({ pre: { params, autorizado: true, bonus: { preLIF, desde: 1n, abierta: true } } });
// Con un 3 %, el contrato no da más del 0,232 % (la curva fija para ese LTV): pre-liquida al llegar a ese tope.
assert.equal(caso(970n, abierta(WAD)).tipo, 'nada', 'recién abierta (0 %): espera');
assert.equal(caso(970n, abierta(WAD + 10n ** 15n)).tipo, 'nada', 'al 0,1 % espera al tope');
assert.match(caso(970n, abierta(WAD + 10n ** 15n)).motivo, /tope de la curva/);
const preTope = caso(970n, abierta(1002319587628865980n)); // lo que devolvió el contrato en Demo.t.sol
assert.equal(preTope.tipo, 'preliquidar', 'en el tope (0,232 %) ya no sirve esperar');
assert.ok(preTope.partes > 0n && preTope.partes < (pos.partes * 12n) / 100n, `límite de cierre de ~11,9 % menos el margen: ${preTope.partes}`);
// Con un 4,5 %, el tope es el 1,139 %: espera al 1 % de la regla.
assert.equal(caso(955n).tipo, 'abrir');
assert.equal(caso(955n, abierta(WAD + 5n * 10n ** 15n)).tipo, 'nada', 'al 0,5 % espera');
const pre = caso(955n, abierta(WAD + E16));
assert.equal(pre.tipo, 'preliquidar');
assert.ok(pre.partes > 0n && pre.partes < (pos.partes * 20n) / 100n, `límite de cierre de ~19,1 % menos el margen: ${pre.partes}`);
assert.equal(caso(970n, { pre: { params, autorizado: false, bonus: { preLIF: WAD, desde: 0n, abierta: false } } }).tipo, 'nada', 'sin autorizar no se pre-liquida');
assert.equal(caso(1000n, abierta(WAD + 2n * E16)).tipo, 'cerrar', 'recuperada con la subasta abierta: se cierra');

// Caída brusca: freno, subasta del liquidador (esperando y liquidando), Morpho y deuda incobrable
const ventana = (bonus, desdeS, hastaS) => ({ subasta: { bonus, bonusMaximo: lifDe(LLTV) - WAD, inicio: BigInt(ahoraS + desdeS), fin: BigInt(ahoraS + hastaS) } });
assert.equal(caso(850n, ventana(0n, 60, 240)).tipo, 'nada', 'durante el freno espera a la exclusiva');
assert.match(caso(850n, ventana(0n, 60, 240)).motivo, /freno/);
assert.equal(caso(850n, ventana(5n * 10n ** 15n, -10, 170)).tipo, 'nada', 'exclusiva al 0,5 %: espera');
const sub = caso(850n, ventana(2n * E16, -60, 120));
assert.equal(sub.tipo, 'subasta');
assert.equal(sub.partes, pos.partes, 'toda la deuda, la garantía alcanza');
assert.equal(caso(850n).tipo, 'liquidar', 'sin ventana, por Morpho');
const incobrable = caso(400n, ventana(2n * E16, -60, 120));
assert.equal(incobrable.tipo, 'subasta');
assert.equal(incobrable.incautar, pos.garantia, 'deuda incobrable inevitable: toda la garantía');
const casi = caso(600n, ventana(2n * E16, -60, 120)); // 6 USDC: alcanza al 2 % (5,88), no con la LIF (6,31)
assert.equal(casi.incautar, (pos.garantia * 999n) / 1000n, 'casi toda la garantía');
assert.ok(aDevolver(casi, mercado, pos, 600n * E16, 8, 6, lifDe(LLTV)) <= 5_600_000n);

// Sin precio y sin deuda
assert.equal(caso(1000n, { lectura: 1 }).tipo, 'nada');
assert.equal(decidir({ mercado, pos: { ...pos, partes: 0n }, precio: WAD, lectura: 0, decGarantia: 8, decPrestamo: 6, lltv: LLTV, pre: null, subasta: null, ahoraS }).tipo, 'quitar');

// Codificación
const yo = '0x' + 'ab'.repeat(20);
const mp = { prestamo: '0x3600000000000000000000000000000000000000', garantia: '0x' + '22'.repeat(20), oraculo: '0x' + '33'.repeat(20), irm: '0x' + '44'.repeat(20), lltv: LLTV };
assert.equal(llamar.preLiquidate(yo, 0n, 7n).length, 2 + 8 + 64 * 5);
assert.equal(llamar.preLiquidate(yo, 0n, 7n).slice(10 + 64 * 3, 10 + 64 * 4), palabra(128), 'offset de los bytes');
assert.equal(llamar.liquidate(mp, yo, 0n, 7n).length, 2 + 8 + 64 * 10);
assert.equal(llamar.liquidate(mp, yo, 0n, 7n).slice(10 + 64 * 8, 10 + 64 * 9), palabra(288), 'offset de los bytes de liquidate');
assert.equal(llamar.liquidar(mp, yo, 0n, 7n, yo).length, 2 + 8 + 64 * 9);
assert.equal(llamar.liquidate(mp, yo, 0n, 7n).slice(0, 10), '0xd8eabcb8', 'selector de Morpho.liquidate');
assert.equal(llamar.position('0x' + '55'.repeat(32), yo).slice(0, 10), '0x93c52062');
assert.equal(EVENTO_BORROW, '0x570954540bed6b1304a87dfe815a5eda4a648f7097a16240dcd85c9b5fd42a43', 'topic de Borrow de Morpho');
const log = { topics: [EVENTO_BORROW, '0x' + '55'.repeat(32), '0x' + '0'.repeat(24) + 'ab'.repeat(20), '0x' + '0'.repeat(64)] };
assert.deepEqual(deBorrow(log), { id: '0x' + '55'.repeat(32), prestatario: yo });
assert.deepEqual(leerBonusPre('0x' + palabra(WAD + 1n) + palabra(5) + palabra(1)), { preLIF: WAD + 1n, desde: 5n, abierta: true });
assert.equal(leerParamsPre('0x' + [params.preLltv, params.preLCF1, params.preLCF2, params.preLIF1, params.preLIF2, BigInt(params.oraculo)].map(palabra).join('')).oraculo, params.oraculo);

// Con el despliegue de verdad (si está): cada id coincide con el de sus MarketParams.
const real = join(RAIZ, 'deployments', 'arc-testnet.json');
if (existsSync(real)) {
  const d = JSON.parse(readFileSync(real, 'utf8'));
  const v04r = join(RAIZ, 'deployments', 'arc-testnet-v04.json');
  const v04 = existsSync(v04r) ? JSON.parse(readFileSync(v04r, 'utf8')) : null;
  const ms = mercadosKeeper(d, v04, null);
  assert.ok(ms.size >= 11);
  for (const m of ms.values()) assert.equal(idDe(m.mp), m.id);
}
assert.ok(REGLA_KEEPER.bonusMinPre === 10n ** 16n);
// Registros: el RPC de Arc rechaza más de 10.000 bloques (-32012); se pagina en tramos de 9.999 y se avisa tramo a tramo.
{
  let consultas = 0;
  const rpcArc = async (metodo, [f]) => {
    consultas++;
    const a = Number(f.fromBlock), b = Number(f.toBlock);
    if (b - a + 1 > 10_000) throw new Error('eth_getLogs: block range exceeds 10000 (-32012)');
    const hay = [];
    for (let x = Math.ceil(a / 25_000) * 25_000; x <= b; x += 25_000) hay.push({ blockNumber: '0x' + x.toString(16) });
    return hay;
  };
  const tramos = [];
  const logs = await leerRegistros(rpcArc, {}, 1, 100_000, { pausaMs: 0, alTramo: (l, hasta) => tramos.push(hasta) });
  assert.equal(consultas, 11, '100.000 bloques: 11 consultas de 9.999, sin errores');
  assert.equal(tramos.at(-1), 100_000);
  assert.deepEqual(logs.map((l) => Number(l.blockNumber)), [25_000, 50_000, 75_000, 100_000]);
  consultas = 0;
  await leerRegistros(rpcArc, {}, 1, 100_000, { ventana: 50_000, pausaMs: 0 });
  assert.ok(consultas < 30, `con ventana de 50.000 (antigua) baja sola: ${consultas} consultas`);
  // HTTP 429: espera y repite el mismo tramo, sin achicar la ventana ni perder bloques.
  let cortes = 2;
  const rpcLimitado = async (m, p) => {
    if (cortes-- > 0) throw new Error('rate limit (HTTP 429)');
    return rpcArc(m, p);
  };
  consultas = 0;
  const notas = [];
  const conLimite = await leerRegistros(rpcLimitado, {}, 1, 30_000, { pausaMs: 0, esperaLimiteMs: 1, progreso: (b, h, nota) => notas.push(nota) });
  assert.deepEqual(conLimite.map((l) => Number(l.blockNumber)), [25_000]);
  assert.equal(consultas, 4, 'tras dos 429, las 4 consultas de 9.999 bloques');
  assert.equal(notas.filter(Boolean).length, 2);
  assert.equal(bloqueDePlataforma({ receipts: [{ blockNumber: '0x4a817c8' }, { blockNumber: '0x4a817c0' }] }), 0x4a817c0);
  assert.equal(bloqueDePlataforma(null), undefined);
}
console.log('pruebas del keeper OK (franja, subasta abierta, pre-liquidación, freno, subasta del liquidador, Morpho, deuda incobrable, codificación e ids)');
