/**
 * Comprueba EN LA RED que el despliegue de deployments/arc-testnet.json está completo: que cada contrato existe, que
 * cada mercado está creado en Morpho y tiene su liquidez, que los oráculos usan el LiquidadorSubasta y que las
 * pizarras son del alimentador. Solo lee: no firma ni envía nada.
 *   node scripts/comprobar-despliegue.mjs
 */
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

import { ARC_TESTNET, RAIZ } from './lib/env.mjs';

const RUTA = join(RAIZ, 'deployments', 'arc-testnet.json');
if (!existsSync(RUTA)) {
  console.error('No hay deployments/arc-testnet.json: todavía no se ha enviado el despliegue.');
  process.exit(1);
}
const d = JSON.parse(readFileSync(RUTA, 'utf8'));
const rpc = ARC_TESTNET.rpc;

const pausa = (ms) => new Promise((r) => setTimeout(r, ms));
// El RPC público de Arc limita las peticiones: va despacio y, si aun así lo limita, espera y repite.
async function llamar(method, params) {
  for (let intento = 0; ; intento++) {
    await pausa(150);
    let j;
    try {
      const r = await fetch(rpc, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
        signal: AbortSignal.timeout(20_000),
      });
      if (r.status === 429) throw new Error('rate limit');
      j = await r.json();
    } catch (e) {
      if (intento < 6) {
        await pausa(1000 * 2 ** intento);
        continue;
      }
      throw e;
    }
    if (j.error) {
      if (/rate limit|too many/i.test(j.error.message) && intento < 6) {
        await pausa(1000 * 2 ** intento);
        continue;
      }
      throw new Error(`${method}: ${j.error.message}`);
    }
    return j.result;
  }
}
const tieneCodigo = async (a) => ((await llamar('eth_getCode', [a, 'latest'])) ?? '0x').length > 2;
const leer = (a, datos) => llamar('eth_call', [{ to: a, data: datos }, 'latest']);
const palabra = (hex, i) => BigInt('0x' + (hex.slice(2 + 64 * i, 2 + 64 * (i + 1)) || '0'));
const direccion = (hex) => '0x' + hex.slice(-40).toLowerCase();

let fallos = 0;
let reanudar = false; // falta algo que crea el envío (contratos, mercados) → --reanudar
const ok = (texto) => console.log(`  ✓ ${texto}`);
const mal = (texto, deEnvio = true) => {
  console.log(`  ✗ ${texto}`);
  fallos++;
  if (deEnvio) reanudar = true;
};
const usdc = (wei) => (Number(wei / 10n ** 12n) / 1e6).toFixed(2);

if (Number(await llamar('eth_chainId', [])) !== ARC_TESTNET.chainId) {
  console.error('El RPC no es Arc testnet. No sigo.');
  process.exit(1);
}

console.log('Contratos comunes');
for (const k of ['morpho', 'irm', 'liquidador', 'pizarraChainlink', 'pizarraSodax', 'actualizador', 'lente', 'grifo']) {
  (await tieneCodigo(d[k])) ? ok(`${k} ${d[k]}`) : mal(`${k} no existe todavía (${d[k]})`);
}
if (await tieneCodigo(d.morpho)) {
  direccion(await leer(d.morpho, '0x8da5cb5b')) === d.despliegue.toLowerCase()
    ? ok('Morpho es de la cuenta de despliegue')
    : mal('Morpho tiene otro owner');
}
for (const k of ['pizarraChainlink', 'pizarraSodax']) {
  if (await tieneCodigo(d[k])) {
    direccion(await leer(d[k], '0x117803e3')) === d.alimentador.toLowerCase()
      ? ok(`${k}: solo publica el alimentador`)
      : mal(`${k} tiene otro owner`);
  }
}
const gasAlimentador = BigInt(await llamar('eth_getBalance', [d.alimentador, 'latest']));
gasAlimentador > 0n ? ok(`el alimentador tiene ${usdc(gasAlimentador)} USDC para gas`) : mal('el alimentador no tiene USDC para gas', false);
console.log(`  · cuenta de despliegue: ${usdc(BigInt(await llamar('eth_getBalance', [d.despliegue, 'latest'])))} USDC`);

console.log('\nMercados');
const liquidez = BigInt(d.liquidezPorMercado ?? '0');
for (const m of d.mercados) {
  const faltan = [];
  for (const k of ['token', 'fuenteChainlink', 'fuenteSodax', 'oraculo', 'preliq']) if (!(await tieneCodigo(m[k]))) faltan.push(k);
  let estado = '';
  if (await tieneCodigo(d.morpho)) {
    const mk = await leer(d.morpho, '0x5c60e39a' + m.id.slice(2));
    const suministro = palabra(mk, 0);
    const ultima = palabra(mk, 4);
    if (ultima === 0n) faltan.push('mercado en Morpho');
    else if (suministro < liquidez) faltan.push('liquidez');
    estado = ` · liquidez ${Number(suministro) / 1e6} USDC`;
  }
  if (!faltan.includes('oraculo') && direccion(await leer(m.oraculo, '0x600c6b7a')) !== d.liquidador.toLowerCase()) faltan.push('subasta del oráculo');
  if (faltan.length === 0) ok(`t${m.valor} (grupo ${m.grupo})${estado}`);
  else mal(`t${m.valor}: falta ${faltan.join(', ')}`, !(faltan.length === 1 && faltan[0] === 'liquidez'));
}

console.log('');
if (fallos) {
  console.log(
    reanudar
      ? `Faltan ${fallos} cosas. Primero: bash scripts/desplegar.sh --reanudar (y después, si falta liquidez o gas del alimentador: --reponer)`
      : `Solo falta liquidez o gas del alimentador: bash scripts/desplegar.sh --reponer`,
  );
  process.exit(1);
}
console.log('Despliegue completo en Arc testnet.');
