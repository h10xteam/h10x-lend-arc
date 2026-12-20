/**
 * Prepara la reanudación de un envío de forge que se cortó con una transacción que YA está minada (fallida, o
 * correcta pero sin recibo guardado). forge no guarda el recibo de una transacción fallida, así que con --resume
 * intenta enviarla otra vez con el mismo nonce y se para con "EOA nonce changed unexpectedly". Este script quita
 * del envío guardado las transacciones cuyo nonce la red ya ha usado, para que forge siga por la siguiente.
 *
 * Solo quita transacciones del principio de lo pendiente, y solo si la siguiente que queda es justo la que espera la
 * red; si algo no cuadra, no toca nada. Guarda una copia de los ficheros de forge antes de cambiarlos.
 *   node scripts/quitar-fallidas.mjs            (lo ejecuta solo: bash scripts/desplegar.sh --reanudar)
 */
import { copyFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { ARC_TESTNET, RAIZ } from './lib/env.mjs';

const SCRIPT = process.argv[2] ?? 'PlataformaArc.s.sol';
const CADENA = String(ARC_TESTNET.chainId);
const RUTA = join(RAIZ, 'broadcast', SCRIPT, CADENA, 'run-latest.json');
const RUTA_SENSIBLE = join(RAIZ, 'contracts', 'cache', SCRIPT, CADENA, 'run-latest.json');

const pausa = (ms) => new Promise((r) => setTimeout(r, ms));
async function llamar(method, params) {
  for (let intento = 0; ; intento++) {
    await pausa(150);
    let j;
    try {
      const r = await fetch(ARC_TESTNET.rpc, {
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

if (!existsSync(RUTA)) {
  console.log('No hay ningún envío de forge guardado: nada que preparar.');
  process.exit(0);
}
if (Number(await llamar('eth_chainId', [])) !== ARC_TESTNET.chainId) {
  console.error('El RPC no es Arc testnet. No toco nada.');
  process.exit(1);
}

const sec = JSON.parse(readFileSync(RUTA, 'utf8'));
const txs = sec.transactions ?? [];
const hechas = (sec.receipts ?? []).length;
if (hechas >= txs.length) {
  console.log('forge ya tiene confirmadas todas las transacciones del envío.');
  process.exit(0);
}

const nonceDe = (t) => BigInt(t.transaction.nonce);
const cuenta = txs[hechas].transaction.from;
const nonceRed = BigInt(await llamar('eth_getTransactionCount', [cuenta, 'latest']));

let quitar = 0;
while (hechas + quitar < txs.length && nonceDe(txs[hechas + quitar]) < nonceRed) quitar++;
if (quitar === 0) {
  console.log(`Nada que quitar: la siguiente transacción (nonce ${nonceDe(txs[hechas])}) es la que espera la red.`);
  process.exit(0);
}
if (hechas + quitar < txs.length && nonceDe(txs[hechas + quitar]) !== nonceRed) {
  console.error(
    `No cuadra: tras quitar ${quitar}, la siguiente tendría nonce ${nonceDe(txs[hechas + quitar])} y la red espera ` +
      `${nonceRed}. ¿Se ha enviado algo más desde ${cuenta}? No toco nada.`,
  );
  process.exit(1);
}

let fallidas = 0;
const hashes = [];
for (const t of txs.slice(hechas, hechas + quitar)) {
  const recibo = t.hash ? await llamar('eth_getTransactionReceipt', [t.hash]) : null;
  const estado = !recibo ? 'ya usado en la red (sin recibo a mano)' : recibo.status === '0x1' ? 'minada, correcta' : 'minada, FALLIDA';
  if (recibo && recibo.status !== '0x1') fallidas++;
  if (t.hash) hashes.push(t.hash.toLowerCase());
  const que = [t.contractName, t.function].filter(Boolean).join(' · ') || t.transactionType || 'transacción';
  console.log(`  quito nonce ${nonceDe(t)}: ${que} → ${estado}`);
}

const sello = new Date().toISOString().replace(/[:.]/g, '-');
copyFileSync(RUTA, `${RUTA}.antes-${sello}`);
const total = txs.length;
sec.transactions.splice(hechas, quitar);
sec.pending = (sec.pending ?? []).filter((h) => !hashes.includes(String(h).toLowerCase()));
writeFileSync(RUTA, JSON.stringify(sec, null, 2) + '\n');

if (existsSync(RUTA_SENSIBLE)) {
  const sens = JSON.parse(readFileSync(RUTA_SENSIBLE, 'utf8'));
  if (Array.isArray(sens.transactions) && sens.transactions.length === total) {
    copyFileSync(RUTA_SENSIBLE, `${RUTA_SENSIBLE}.antes-${sello}`);
    sens.transactions.splice(hechas, quitar);
    writeFileSync(RUTA_SENSIBLE, JSON.stringify(sens, null, 2) + '\n');
  } else {
    console.log('  (el fichero de valores sensibles de forge no tiene la misma forma: lo dejo como está)');
  }
}

console.log(`Quitadas ${quitar}. forge seguirá por el nonce ${nonceRed}. Copia de antes: run-latest.json.antes-${sello}`);
if (fallidas) console.log('Lo que hacía una transacción fallida no está hecho: si era el supply de liquidez, lo repone --reponer.');
