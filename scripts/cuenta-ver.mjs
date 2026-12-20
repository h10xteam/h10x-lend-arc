/**
 * Estado de la cuenta de despliegue en Arc TESTNET: red, saldo de USDC (las dos interfaces) y transacciones enviadas.
 * Solo lee: no firma ni envía nada.
 *   node scripts/cuenta-ver.mjs                 → la cuenta de despliegue
 *   node scripts/cuenta-ver.mjs --alimentador   → la del alimentador
 */
import { ARC_TESTNET, RUTA_ENV, RUTA_ENV_ALIMENTADOR, leerEnv } from './lib/env.mjs';

const env = leerEnv(process.argv.includes('--alimentador') ? RUTA_ENV_ALIMENTADOR : RUTA_ENV);
const cuenta = env.ARC_CUENTA;
const rpc = env.ARC_RPC || ARC_TESTNET.rpc;

async function llamar(method, params) {
  const r = await fetch(rpc, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
    signal: AbortSignal.timeout(15_000),
  });
  if (!r.ok) throw new Error(`${method}: HTTP ${r.status}`);
  const j = await r.json();
  if (j.error) throw new Error(`${method}: ${j.error.message}`);
  return j.result;
}

const formato = (valor, decimales, mostrar = 6) => {
  const s = valor.toString().padStart(decimales + 1, '0');
  return `${s.slice(0, -decimales)}.${s.slice(-decimales).slice(0, mostrar)}`;
};

const chainId = Number(await llamar('eth_chainId', []));
if (chainId !== ARC_TESTNET.chainId) {
  console.error(`El RPC no es Arc testnet (chain ID ${chainId}). No sigo.`);
  process.exit(1);
}
const nativo = BigInt(await llamar('eth_getBalance', [cuenta, 'latest']));
const datosBalance = '0x70a08231' + cuenta.slice(2).toLowerCase().padStart(64, '0'); // balanceOf(cuenta)
const erc20 = BigInt(await llamar('eth_call', [{ to: ARC_TESTNET.usdc, data: datosBalance }, 'latest']));
const nonce = Number(await llamar('eth_getTransactionCount', [cuenta, 'latest']));
const bloque = Number(await llamar('eth_blockNumber', []));

console.log(`Arc testnet (chain ID ${chainId}), bloque ${bloque}`);
console.log(`  Cuenta: ${cuenta}  ${ARC_TESTNET.explorador}/address/${cuenta}`);
console.log(`  USDC (nativo, 18 decimales): ${formato(nativo, 18)}`);
console.log(`  USDC (ERC-20, 6 decimales):  ${formato(erc20, 6)}`);
console.log(`  Transacciones enviadas: ${nonce}`);
if (erc20 === 0n) console.log(`\nSin USDC todavía: pídelo en ${ARC_TESTNET.grifo} (Arc Testnet, USDC).`);
