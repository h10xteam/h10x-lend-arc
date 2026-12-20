/**
 * Comprueba un feed de Chainlink en Arc testnet antes de usarlo (v0.4): node scripts/chainlink-arc.mjs 0x…
 * Dice qué par es, sus decimales, el último precio y su edad. Si es EURC/USD o EUR/USD y está vivo, se puede poner en
 * .env como ARC_CHAINLINK_EURUSD=0x… antes de desplegar la v0.4 (entonces el euro de los mercados en EURC lo da
 * Chainlink en Arc directamente, sin el alimentador). Las direcciones: data.chain.link → Arc Testnet.
 */
import { ARC_TESTNET } from './lib/env.mjs';
import { clienteRpc } from './lib/evm.mjs';

const feed = process.argv[2];
if (!/^0x[0-9a-fA-F]{40}$/.test(feed ?? '')) {
  console.error('Uso: node scripts/chainlink-arc.mjs 0x<dirección del feed en Arc testnet>');
  process.exit(1);
}
const rpc = clienteRpc(ARC_TESTNET.rpc);
const llamar = (data) => rpc('eth_call', [{ to: feed, data }, 'latest']);
try {
  const crudo = (await llamar('0x7284e416')).slice(2);
  const largo = Number(BigInt('0x' + crudo.slice(64, 128)));
  const descripcion = Buffer.from(crudo.slice(128, 128 + largo * 2), 'hex').toString('utf8');
  const decimales = Number(BigInt(await llamar('0x313ce567')));
  const r = (await llamar('0xfeaf968c')).slice(2);
  const palabra = (i) => BigInt('0x' + r.slice(i * 64, (i + 1) * 64));
  let respuesta = palabra(1);
  if (respuesta >= 1n << 255n) respuesta -= 1n << 256n;
  const edad = Math.floor(Date.now() / 1000) - Number(palabra(3));
  console.log(`${descripcion} · ${decimales} decimales · ${Number(respuesta) / 10 ** decimales} · hace ${Math.round(edad / 60)} min`);
  const esEuro = /^EURC?\s*\/\s*USD$/i.test(descripcion.trim());
  if (esEuro && respuesta > 0n && edad < 25 * 3600) console.log(`✓ Vale para los mercados en EURC: añade a .env ARC_CHAINLINK_EURUSD=${feed}`);
  else console.log('✗ No es un feed EURC/USD o EUR/USD vivo: no lo uses para la v0.4.');
} catch (e) {
  console.error(`✗ No responde como un feed de Chainlink: ${e instanceof Error ? e.message : e}`);
  process.exit(1);
}
