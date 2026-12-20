/**
 * Pruebas del agente protector y del cliente de Circle, sin red: node scripts/pruebas-agente.mjs
 */
import assert from 'node:assert/strict';
import { generateKeyPairSync, constants, privateDecrypt } from 'node:crypto';

import {
  EVENTO_DEPOSITADO,
  REGLA_AGENTE,
  decodificarEstado,
  deRegistro,
  fmtFactor,
  idDe,
  leerRegistros,
  llamadaEstado,
  llamadaProteger,
  mercadosDe,
  motivoProteger,
} from './lib/agente.mjs';
import { cifrarSecreto, clienteCircle } from './lib/circle.mjs';
import { keccak256 } from './lib/direccion.mjs';
import { selector } from './lib/evm.mjs';

const W = (v) => BigInt(v).toString(16).padStart(64, '0');
const USDC = '0x3600000000000000000000000000000000000000';
const EURC = '0x89B50855Aa3bE2F677cD6303Cec089B5F319D72a';
const d = {
  usdc: USDC,
  irm: '0x17d4F366d3bFb7fca58496b492E0e3dd7A494538',
  mercados: [{ valor: 'NVDA', id: '0x' + 'aa'.repeat(32), token: '0x7bcd0eedb9a08fcc7704702210250845f00045fc', oraculo: '0xc07bf7f4298ef360757f41bd7e61ac931539a98d', lltv: '625000000000000000' }],
};
const v04 = { eurc: EURC, mercadosEurc: [{ valor: 'NVDA', id: '0x' + 'BB'.repeat(32), token: '0x7bcd0eedb9a08fcc7704702210250845f00045fc', oraculo: '0x1111111111111111111111111111111111111111', lltv: '625000000000000000' }] };

// 1. Mercados y codificación
const ms = mercadosDe(d, v04);
assert.equal(ms.size, 2);
const eu = ms.get('0x' + 'bb'.repeat(32));
assert.equal(eu.clave, 'NVDA·EURC');
assert.equal(eu.prestamo, EURC);
const usuario = '0x327B6cDC3467A888D7C62E40583Ae25860b4f843';
const mp = ms.get('0x' + 'aa'.repeat(32));
const cal = llamadaEstado(usuario, mp);
assert.equal(cal.slice(0, 10), '0x' + selector('estado(address,(address,address,address,address,uint256))'));
assert.equal(cal.length, 2 + 8 + 6 * 64, 'selector + usuario + tupla de 5 palabras');
assert.equal(cal.slice(10, 74), W(usuario));
assert.equal(cal.slice(74, 138), W(USDC));
assert.equal(cal.slice(-64), W(625000000000000000n));
assert.equal(llamadaProteger(usuario, mp).slice(10), cal.slice(10), 'mismos argumentos');
assert.equal(idDe(mp), '0x' + keccak256(Buffer.from(cal.slice(74), 'hex')).toString('hex'), 'id = keccak(abi.encode(mp))');

// 2. Estado y regla
const MAX = (1n << 256n) - 1n;
const estadoHex = (o) => '0x' + [o.presupuesto, o.umbral, o.objetivo, o.deuda, o.factor, o.conPrecio ? 1 : 0, o.activable ? 1 : 0].map(W).join('');
const base = { presupuesto: 200_000_000n, umbral: 1_150_000_000_000_000_000n, objetivo: 1_400_000_000_000_000_000n, deuda: 500_000_000n, factor: 1_125_000_000_000_000_000n, conPrecio: true, activable: true };
const e = decodificarEstado(estadoHex(base));
assert.deepEqual(e, base);
assert.match(motivoProteger(e, { ahoraS: 1000 }), /1\.1250 < umbral 1\.1500/);
assert.equal(motivoProteger({ ...e, conPrecio: false, activable: false }, { ahoraS: 1000 }), null, 'sin precio (bolsa cerrada)');
assert.equal(motivoProteger({ ...e, activable: false }, { ahoraS: 1000 }), null, 'sano');
assert.equal(motivoProteger(e, { ahoraS: 1000, ultimoIntentoS: 1000 - REGLA_AGENTE.esperaTrasProtegerS + 1 }), null, 'recién intentado');
assert.equal(fmtFactor(MAX), '∞');

// 3. Registros
const topicoId = '0x' + 'bb'.repeat(32);
assert.equal(EVENTO_DEPOSITADO, '0x' + keccak256(Buffer.from('Depositado(address,bytes32,uint256,uint256)')).toString('hex'));
assert.deepEqual(deRegistro({ topics: [EVENTO_DEPOSITADO, '0x' + W(usuario), topicoId] }), { usuario: usuario.toLowerCase(), id: topicoId });
assert.equal(deRegistro({ topics: ['0x' + '00'.repeat(32)] }), null);
let llamadas = 0;
const rpcQueLimita = async (m, [f]) => {
  llamadas++;
  const ancho = Number(f.toBlock) - Number(f.fromBlock) + 1;
  if (ancho > 10_000) throw new Error('block range too large');
  return [{ desde: Number(f.fromBlock) }];
};
const logs = await leerRegistros(rpcQueLimita, {}, 1, 100_000);
assert.ok(logs.length >= 10 && llamadas > logs.length, 'parte la ventana hasta que el RPC la acepta');

// 4. Cliente de Circle
const { publicKey, privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
const pem = publicKey.export({ type: 'pkcs1', format: 'pem' });
const secreto = 'ab'.repeat(32);
const c1 = cifrarSecreto(secreto, pem);
assert.notEqual(c1, cifrarSecreto(secreto, pem), 'RSA-OAEP es aleatorio: uno nuevo en cada petición');
assert.equal(privateDecrypt({ key: privateKey, padding: constants.RSA_PKCS1_OAEP_PADDING, oaepHash: 'sha256' }, Buffer.from(c1, 'base64')).toString('hex'), secreto);
assert.throws(() => cifrarSecreto('ab', pem), /32 bytes/);

const peticiones = [];
let estados = ['INITIATED', 'SENT', 'COMPLETE'];
const fetchFalso = async (url, init) => {
  const ruta = url.replace('https://api.circle.com/v1/w3s', '');
  const cuerpo = init.body ? JSON.parse(init.body) : null;
  peticiones.push({ ruta, metodo: init.method, cuerpo, auth: init.headers.authorization });
  const json = (o) => ({ ok: true, status: 200, text: async () => JSON.stringify({ data: o }) });
  if (ruta === '/config/entity/publicKey') return json({ publicKey: pem });
  if (ruta === '/developer/transactions/contractExecution') return json({ id: 'tx-1', state: 'INITIATED' });
  if (ruta === '/transactions/tx-1') return json({ transaction: { id: 'tx-1', state: estados.shift(), txHash: '0xabc' } });
  return { ok: false, status: 404, text: async () => JSON.stringify({ code: 1, message: 'no' }) };
};
const circle = clienteCircle({ apiKey: 'TEST_API_KEY:x:y', secreto, pedir: fetchFalso });
const id = await circle.ejecutar({ walletId: 'w-1', contrato: '0x' + '12'.repeat(20), datos: llamadaProteger(usuario, mp) });
assert.equal(id, 'tx-1');
const ej = peticiones.find((p) => p.ruta === '/developer/transactions/contractExecution');
assert.equal(ej.auth, 'Bearer TEST_API_KEY:x:y');
assert.equal(ej.cuerpo.callData, llamadaProteger(usuario, mp));
assert.equal(ej.cuerpo.walletId, 'w-1');
assert.ok(ej.cuerpo.idempotencyKey && ej.cuerpo.entitySecretCiphertext, 'idempotencyKey y ciphertext');
assert.equal(privateDecrypt({ key: privateKey, padding: constants.RSA_PKCS1_OAEP_PADDING, oaepHash: 'sha256' }, Buffer.from(ej.cuerpo.entitySecretCiphertext, 'base64')).toString('hex'), secreto);
const fin = await circle.esperar('tx-1', { pausaMs: 1 });
assert.deepEqual(fin, { ok: true, hash: '0xabc', estado: 'COMPLETE' });
estados = ['FAILED'];
const mal = await circle.esperar('tx-1', { pausaMs: 1 });
assert.equal(mal.ok, false);
await assert.rejects(() => circle.llamar('GET', '/nada'), /HTTP 404 · no \(código 1\)/);
assert.throws(() => clienteCircle({ apiKey: '' }), /CIRCLE_API_KEY/);

console.log('pruebas del agente OK (mercados, ABI de estado/proteger, id de Morpho, regla, registros, cifrado del entity secret y API de Circle)');
