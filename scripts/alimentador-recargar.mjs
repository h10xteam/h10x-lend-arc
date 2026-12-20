/**
 * Envía USDC de Arc testnet (el del gas) de la cuenta de despliegue a la del alimentador de precios.
 *
 *   node scripts/alimentador-recargar.mjs 5
 *
 * También se puede pedir directamente al grifo de Circle (https://faucet.circle.com) para la dirección del alimentador.
 */
import { ARC_TESTNET, RUTA_ENV, RUTA_ENV_ALIMENTADOR, leerEnv } from './lib/env.mjs';
import { clienteRpc, cuentaArc, usdcNativo } from './lib/evm.mjs';

const cantidad = Number(process.argv[2]);
if (!Number.isFinite(cantidad) || cantidad <= 0 || cantidad > 50) {
  console.error('Uso: node scripts/alimentador-recargar.mjs <USDC, de 0.01 a 50>');
  process.exit(1);
}
const despliegue = leerEnv(RUTA_ENV);
const alimentador = leerEnv(RUTA_ENV_ALIMENTADOR).ARC_CUENTA;
if (!/^0x[0-9a-fA-F]{40}$/.test(alimentador ?? '')) {
  console.error('✗ No encuentro la dirección del alimentador en .env.alimentador.');
  process.exit(1);
}
const rpc = clienteRpc(despliegue.ARC_RPC || ARC_TESTNET.rpc);
if (Number(await rpc('eth_chainId')) !== ARC_TESTNET.chainId) {
  console.error('✗ El RPC no es Arc testnet.');
  process.exit(1);
}
const cuenta = cuentaArc({ rpc, chainId: ARC_TESTNET.chainId, claveHex: despliegue.ARC_CLAVE });
const valor = BigInt(Math.round(cantidad * 1e6)) * 10n ** 12n;
const antes = BigInt(await rpc('eth_getBalance', [alimentador, 'latest']));
if ((await cuenta.saldo()) < valor + 10n ** 17n) {
  console.error(`✗ La cuenta de despliegue tiene ${usdcNativo(await cuenta.saldo())} USDC: no llega para ${cantidad} y el gas.`);
  process.exit(1);
}
try {
  const r = await cuenta.enviar({ to: alimentador, value: valor });
  if (!r.ok) throw new Error(`la transacción falló: ${ARC_TESTNET.explorador}/tx/${r.hash}`);
  const despues = BigInt(await rpc('eth_getBalance', [alimentador, 'latest']));
  console.log(`✓ ${cantidad} USDC al alimentador ${alimentador}: tenía ${usdcNativo(antes)}, ahora ${usdcNativo(despues)} · ${ARC_TESTNET.explorador}/tx/${r.hash}`);
} catch (e) {
  console.error(`✗ ${e instanceof Error ? e.message : String(e)}`);
  process.exit(1);
}
