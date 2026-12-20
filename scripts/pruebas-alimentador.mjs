/**
 * Pruebas sin red del alimentador de precios en Arc: firma (vector oficial de EIP-155, verificación independiente con
 * node:crypto y recuperación del firmante), RLP, ABI, y la lógica portada de Hedera: horario de la bolsa, regla de
 * publicación, conversiones, lectura de Chainlink y SODAX con respuestas simuladas, entradas de las pizarras, lectura de
 * la Lente y cuándo llamar a actualizar().
 *
 *   node scripts/pruebas-alimentador.mjs
 */
import { strict as assert } from 'node:assert';
import { createHash, createPublicKey, randomBytes, verify } from 'node:crypto';

import {
  CAMPOS_LENTE_MERCADO,
  REGLA,
  chainlinkA18,
  chainlinkValido,
  decimalA18,
  difBps,
  entradaPizarra,
  estadoBolsa,
  estadoDeLente,
  horaNuevaYork,
  inicioSesion,
  leerChainlink,
  leerSodax,
  motivoActualizar,
  motivoPublicar,
  usd18,
} from './lib/alimentador.mjs';
import { direccionDeClave, keccak256 } from './lib/direccion.mjs';
import {
  decodificarDosListas,
  decodificarLista,
  desRlp,
  firmarEip155,
  firmarEip1559,
  firmarHash,
  llamadaConLista,
  llamadaDireccionYLista,
  motivoRevert,
  publicaDeClave,
  recuperarDireccion,
  rlp,
  selector,
} from './lib/evm.mjs';

const E18 = 10n ** 18n;
const utc = (s) => new Date(`${s}Z`);
const seg = (d) => Math.floor(d.getTime() / 1000);
const hex = (b) => Buffer.from(b).toString('hex');

function firma() {
  // Keccak-256 de la cadena vacía
  assert.equal(hex(keccak256(Buffer.alloc(0))), 'c5d2460186f7233c927e7db2dcc703c0e500b653ca82273b7bfad8045d85a470');
  // Vector oficial de EIP-155 (clave 0x46…46): hash a firmar y transacción firmada byte a byte (k de RFC 6979)
  const clave = '0x' + '46'.repeat(32);
  assert.equal(direccionDeClave(clave), '0x9d8a62f656a8d1615c1294fd71e9cfb3e4855a4f');
  const t = firmarEip155({ nonce: 9, gasPrice: 20_000_000_000n, gas: 21000, to: '0x' + '35'.repeat(20), value: E18, data: '0x', chainId: 1 }, clave);
  assert.equal(t.hashFirma, '0xdaf5a779ae972f972197303d7b574746c7ef83eadac0f2791ad23db92e4c8e53');
  assert.equal(
    t.crudo,
    '0xf86c098504a817c800825208943535353535353535353535353535353535353535880de0b6b3a76400008025a028ef61340bd939bc2195fe537567866003e1a15d3c71ff63e1590620aa636276a067cbe9d8997f761aecb703304b3800ccf555c9f3dc64214b297fb1966a3b6d83',
  );
  // 40 claves al azar: la firma la acepta node:crypto (OpenSSL) y se recupera el firmante; s siempre baja
  const N = 0xfffffffffffffffffffffffffffffffebaaedce6af48a03bbfd25e8cd0364141n;
  for (let i = 0; i < 40; i++) {
    const c = '0x' + randomBytes(32).toString('hex');
    const msg = randomBytes(50);
    const h = createHash('sha256').update(msg).digest();
    const f = firmarHash(h, c);
    assert.ok(f.s <= N / 2n);
    const pub = publicaDeClave(c);
    const jwk = { kty: 'EC', crv: 'secp256k1', x: pub.subarray(1, 33).toString('base64url'), y: pub.subarray(33).toString('base64url') };
    const sig = Buffer.from(f.r.toString(16).padStart(64, '0') + f.s.toString(16).padStart(64, '0'), 'hex');
    assert.ok(verify('sha256', msg, { key: createPublicKey({ key: jwk, format: 'jwk' }), dsaEncoding: 'ieee-p1363' }, sig));
    assert.equal(recuperarDireccion(h, f), direccionDeClave(c));
  }
  // EIP-1559 en Arc: tipo 2, 12 campos, chain ID de Arc y el firmante correcto
  const tx = { chainId: 5042002, nonce: 7, maxPriorityFeePerGas: 10n ** 9n, maxFeePerGas: 300n * 10n ** 9n, gas: 150_000, to: '0x' + 'ab'.repeat(20), value: 0n, data: '0x12345678' };
  const f = firmarEip1559(tx, clave);
  assert.equal(f.desde, direccionDeClave(clave));
  assert.equal(f.crudo.slice(0, 4), '0x02');
  const campos = desRlp(Buffer.from(f.crudo.slice(4), 'hex'));
  assert.equal(campos.length, 12);
  assert.equal(BigInt('0x' + hex(campos[0])), 5042002n);
  assert.equal(hex(campos[5]), 'ab'.repeat(20));
  assert.equal(hex(campos[7]), '12345678');
  assert.deepEqual(campos[8], []);
  // Recuperar el firmante a partir de lo que va en la transacción
  const aFirmar = keccak256(Buffer.concat([Buffer.from([2]), rlp(campos.slice(0, 9))]));
  const firmaTx = { paridad: campos[9].length ? campos[9][0] : 0, r: BigInt('0x' + hex(campos[10])), s: BigInt('0x' + hex(campos[11])) };
  assert.equal(recuperarDireccion(aFirmar, firmaTx), direccionDeClave(clave));
  assert.equal(f.hash, '0x' + hex(keccak256(Buffer.from(f.crudo.slice(2), 'hex'))));
}

function rlpYAbi() {
  assert.equal(hex(rlp(Buffer.from('dog'))), '83646f67');
  assert.equal(hex(rlp([Buffer.from('cat'), Buffer.from('dog')])), 'c88363617483646f67');
  assert.equal(hex(rlp(0n)), '80');
  assert.equal(hex(rlp(15n)), '0f');
  assert.equal(hex(rlp(1024n)), '820400');
  assert.equal(hex(rlp([])), 'c0');
  assert.equal(hex(rlp(Buffer.from('Lorem ipsum dolor sit amet, consectetur adipisicing elit'))).slice(0, 4), 'b838');
  assert.deepEqual(desRlp(rlp([[], [[]], [[], [[]]]])), [[], [[]], [[], [[]]]]);
  assert.equal(selector('transfer(address,uint256)'), 'a9059cbb');
  assert.equal(selector('OWNER()'), '117803e3');
  // publicar(uint256[]) con dos entradas
  const datos = llamadaConLista('publicar(uint256[])', [1n, 2n]);
  assert.equal(datos.slice(0, 10), '0x' + selector('publicar(uint256[])'));
  assert.equal(datos.length, 2 + 8 + 64 * 4);
  assert.equal(BigInt('0x' + datos.slice(10, 74)), 32n);
  assert.equal(BigInt('0x' + datos.slice(74, 138)), 2n);
  // actualizar(address[])
  const a = llamadaConLista('actualizar(address[])', ['0x' + '11'.repeat(20)]);
  assert.ok(a.endsWith('0'.repeat(24) + '11'.repeat(20)));
  // mercados(address,bytes32[])
  const m = llamadaDireccionYLista('mercados(address,bytes32[])', '0x' + '22'.repeat(20), ['0x' + 'ff'.repeat(32)]);
  assert.equal(BigInt('0x' + m.slice(74, 138)), 64n);
  assert.ok(m.endsWith('ff'.repeat(32)));
  // Respuestas
  const w = (x) => x.toString(16).padStart(64, '0');
  assert.deepEqual(decodificarLista('0x' + w(32n) + w(3n) + w(5n) + w(6n) + w(7n)), [5n, 6n, 7n]);
  assert.deepEqual(decodificarDosListas('0x' + w(64n) + w(160n) + w(2n) + w(1n) + w(2n) + w(2n) + w(3n) + w(4n)), [[1n, 2n], [3n, 4n]]);
  assert.throws(() => decodificarLista('0x' + w(32n) + w(5n) + w(1n)), /más larga/);
  // Motivos de revert
  assert.equal(motivoRevert('0x' + selector('SoloOwner()')), 'SoloOwner()');
  const errorString = '0x08c379a0' + w(32n) + w(4n) + Buffer.from('hola').toString('hex').padEnd(64, '0');
  assert.equal(motivoRevert(errorString), 'hola');
}

function horario() {
  // Lunes 14-12-2026 (horario de invierno en Nueva York: UTC−5). Apertura 14:30 UTC, cierre 21:00 UTC.
  assert.equal(estadoBolsa(utc('2026-12-14T14:29:59')).abierta, false);
  assert.equal(estadoBolsa(utc('2026-12-14T14:30:00')).abierta, true);
  assert.equal(estadoBolsa(utc('2026-12-14T20:59:59')).abierta, true);
  assert.equal(estadoBolsa(utc('2026-12-14T21:00:00')).abierta, false);
  assert.match(estadoBolsa(utc('2026-12-14T21:00:00')).motivo, /cierre, a las 16:00/);
  // Fin de semana (incluido el domingo 20-12-2026) y la apertura del lunes 21 a las 15:30 de Madrid
  assert.match(estadoBolsa(utc('2026-12-12T16:00:00')).motivo, /fin de semana/);
  assert.match(estadoBolsa(utc('2026-12-20T12:40:00')).motivo, /fin de semana/);
  assert.equal(estadoBolsa(utc('2026-12-21T14:29:00')).abierta, false);
  assert.equal(estadoBolsa(utc('2026-12-21T14:30:00')).abierta, true);
  // Domingo 23:30 en Nueva York = lunes 04:30 UTC: sigue siendo domingo allí
  assert.equal(horaNuevaYork(utc('2026-12-14T04:30:00')).semana, 7);
  // Nochebuena cierra a las 13:00 (18:00 UTC); Navidad cerrado
  assert.equal(estadoBolsa(utc('2026-12-24T17:59:00')).abierta, true);
  assert.equal(estadoBolsa(utc('2026-12-24T18:00:00')).abierta, false);
  assert.match(estadoBolsa(utc('2026-12-25T16:00:00')).motivo, /festivo/);
  // Año nuevo y Martin Luther King 2027
  assert.equal(estadoBolsa(utc('2027-01-01T16:00:00')).abierta, false);
  assert.equal(estadoBolsa(utc('2027-01-18T16:00:00')).abierta, false);
  assert.equal(estadoBolsa(utc('2027-01-19T16:00:00')).abierta, true);
  // Horario de verano (desde el 14-03-2027, UTC−4): abre a las 13:30 UTC
  assert.equal(estadoBolsa(utc('2027-03-15T13:29:00')).abierta, false);
  assert.equal(estadoBolsa(utc('2027-03-15T13:30:00')).abierta, true);
  assert.equal(estadoBolsa(utc('2027-03-15T19:59:00')).abierta, true);
  assert.equal(estadoBolsa(utc('2027-03-15T20:00:00')).abierta, false);
  // Viernes Santo 2027 cerrado; Acción de Gracias cerrado y el día siguiente hasta las 13:00
  assert.equal(estadoBolsa(utc('2027-03-26T15:00:00')).abierta, false);
  assert.equal(estadoBolsa(utc('2027-11-25T16:00:00')).abierta, false);
  assert.equal(estadoBolsa(utc('2027-11-26T17:59:00')).abierta, true);
  assert.equal(estadoBolsa(utc('2027-11-26T18:00:00')).abierta, false);
  // Fuera del calendario: avisa
  assert.equal(estadoBolsa(utc('2028-01-04T16:00:00')).fueraDeCalendario, true);
  assert.equal(estadoBolsa(utc('2027-12-30T16:00:00')).fueraDeCalendario, false);
  // Apertura de hoy
  assert.equal(inicioSesion(utc('2026-12-14T16:45:37')), seg(utc('2026-12-14T14:30:00')));
  assert.equal(inicioSesion(utc('2027-03-15T13:30:00')), seg(utc('2027-03-15T13:30:00')));
}

function regla() {
  const p = 180n * E18;
  const t = 1_800_000_000;
  assert.equal(motivoPublicar(null, p, t), 'primer precio');
  assert.equal(motivoPublicar({ precio18: p, fecha: t }, p, t + 30), null);
  assert.equal(motivoPublicar({ precio18: p, fecha: t }, (p * 10_019n) / 10_000n, t + 30), null);
  assert.match(motivoPublicar({ precio18: p, fecha: t }, (p * 10_020n) / 10_000n, t + 30) ?? '', /movimiento del 0\.20 %/);
  assert.match(motivoPublicar({ precio18: p, fecha: t }, (p * 9_979n) / 10_000n, t + 30) ?? '', /movimiento/);
  assert.equal(motivoPublicar({ precio18: p, fecha: t }, p, t + REGLA.latidoS - 1), null);
  assert.match(motivoPublicar({ precio18: p, fecha: t }, p, t + REGLA.latidoS) ?? '', /latido \(10 min\)/);
  assert.equal(motivoPublicar({ precio18: p, fecha: t }, 0n, t + 9999), null);
  // El latido es menor que la antigüedad máxima del oráculo (900 s) con margen para una vuelta y la confirmación
  assert.ok(REGLA.latidoS + REGLA.cadaMs / 1000 + 60 < 900);
  assert.equal(difBps(100n, 101n), 99n);
  assert.equal(difBps(101n, 100n), 100n);
  assert.equal(difBps(0n, 100n), 10_000n);
}

function conversiones() {
  assert.equal(decimalA18('239.19'), 23_919n * 10n ** 16n);
  assert.equal(decimalA18('1'), E18);
  assert.equal(decimalA18('0.000000000000000001'), 1n);
  assert.equal(decimalA18('0.0000000000000000019'), 1n);
  assert.equal(decimalA18('0'), null);
  assert.equal(decimalA18('-1'), null);
  assert.equal(decimalA18('1e5'), null);
  assert.equal(decimalA18(''), null);
  assert.equal(chainlinkA18(18_012_345_678n, 8), 180_123_456_780_000_000_000n);
  assert.equal(chainlinkA18(5n * E18, 18), 5n * E18);
  assert.equal(usd18(180_126n * 10n ** 15n), '180.13');
}

const palabra = (v) => (v < 0n ? (1n << 256n) + v : v).toString(16).padStart(64, '0');
const respuesta = (cuerpo, status = 200) => Promise.resolve({ ok: status < 400, status, json: () => Promise.resolve(cuerpo) });

async function fuentes() {
  const ahora = 1_800_000_000;
  const ronda = (precio, fecha) => `0x${palabra(7n)}${palabra(precio)}${palabra(BigInt(fecha))}${palabra(BigInt(fecha))}${palabra(7n)}`;
  let peticion = null;
  const pedirCl = (resultado) => (url, init) => {
    peticion = { url, body: init?.body };
    return respuesta({ jsonrpc: '2.0', id: 1, result: resultado });
  };
  const l = await leerChainlink(pedirCl(ronda(18_000_000_000n, ahora - 120)), 'https://rpc', '0xabc', 8, ahora);
  assert.equal(l?.precio18, 180n * E18);
  assert.equal(l?.fechaFuente, ahora - 120);
  const cuerpo = JSON.parse(peticion.body);
  assert.equal(cuerpo.params[0].data, '0xfeaf968c');
  assert.equal(cuerpo.params[0].to, '0xabc');
  assert.equal(await leerChainlink(pedirCl(ronda(18_000_000_000n, ahora - REGLA.maxEdadChainlinkS - 1)), 'r', '0xabc', 8, ahora), null);
  assert.equal(await leerChainlink(pedirCl(ronda(-5n, ahora)), 'r', '0xabc', 8, ahora), null);
  assert.equal(await leerChainlink(pedirCl(ronda(0n, ahora)), 'r', '0xabc', 8, ahora), null);
  await assert.rejects(leerChainlink(() => respuesta({ error: { message: 'execution reverted' } }), 'r', '0xabc', 8, ahora), /execution reverted/);
  await assert.rejects(leerChainlink(() => respuesta({}, 503), 'r', '0xabc', 8, ahora), /HTTP 503/);

  let urlSodax = '';
  const pedirSo = (velas) => (url) => {
    urlSodax = url;
    return respuesta({ symbol: 'NVDA', quote: 'USD', interval: '1m', candles: velas });
  };
  const s = await leerSodax(
    pedirSo([
      { timestamp: ahora - 180, close: '179.50' },
      { timestamp: ahora - 60, close: '180.25' },
      { timestamp: ahora - 120, close: '179.90' },
    ]),
    'NVDA',
    ahora,
  );
  assert.equal(s?.precio18, 18_025n * 10n ** 16n);
  assert.equal(s?.fechaFuente, ahora - 60);
  assert.match(urlSodax, /^https:\/\/api\.sodax\.com\/v1\/be\/oracle\/candles\?symbol=NVDA&interval=1m&from=\d+&to=\d+$/);
  assert.equal(await leerSodax(pedirSo([{ timestamp: ahora - REGLA.maxEdadSodaxS - 1, close: '180' }]), 'NVDA', ahora), null);
  assert.equal(await leerSodax(pedirSo([]), 'NVDA', ahora), null);
  assert.equal(await leerSodax(pedirSo([{ timestamp: ahora - 10, close: 'NaN' }]), 'NVDA', ahora), null);
  await assert.rejects(leerSodax(() => respuesta({}, 429), 'NVDA', ahora), /HTTP 429/);

  const apertura = ahora - 3600;
  const cl = { precio18: 180n * E18, fechaFuente: apertura - 60 };
  assert.equal(chainlinkValido(cl, null, apertura), null);
  assert.equal(chainlinkValido(cl, { precio18: (180n * E18 * 1_004n) / 1_000n, fechaFuente: ahora }, apertura), cl);
  assert.equal(chainlinkValido(cl, { precio18: (180n * E18 * 1_030n) / 1_000n, fechaFuente: ahora }, apertura), null);
  const clHoy = { precio18: 180n * E18, fechaFuente: apertura + 10 };
  assert.equal(chainlinkValido(clHoy, null, apertura), clHoy);
  assert.equal(chainlinkValido(null, null, apertura), null);
}

function pizarras() {
  const e = entradaPizarra(7, 1405n * 10n ** 17n);
  assert.equal(e >> 192n, 7n);
  assert.equal(e & ((1n << 192n) - 1n), 1405n * 10n ** 17n);
  assert.equal(entradaPizarra(0, 1n), 1n);
  assert.throws(() => entradaPizarra(1, 0n), /fuera de rango/);
  assert.throws(() => entradaPizarra(1, 1n << 192n), /fuera de rango/);
  assert.throws(() => entradaPizarra(-1, E18), /índice/);
  assert.throws(() => entradaPizarra(1.5, E18), /índice/);
}

function lente() {
  const datos = new Array(2 * CAMPOS_LENTE_MERCADO).fill(0n);
  const o = CAMPOS_LENTE_MERCADO;
  datos[7] = 1n;
  datos[8] = 180n * E18;
  datos[12] = 179n * E18;
  datos[17] = 5n * 10n ** 16n;
  datos[o + 7] = 1n;
  datos[o + 10] = 6n * 10n ** 16n;
  datos[o + 11] = 1_800_000_900n;
  datos[o + 14] = 1n;
  datos[o + 15] = 1_800_000_900n;
  datos[o + 16] = 1_800_001_200n;
  const a = estadoDeLente(datos, 0);
  assert.equal(a.responde, true);
  assert.equal(a.precio, 180n * E18);
  assert.equal(a.ema, 179n * E18);
  assert.equal(a.umbral, 5n * 10n ** 16n);
  const b = estadoDeLente(datos, 1);
  assert.equal(b.desviacion, 6n * 10n ** 16n);
  assert.equal(b.cerradoGuardian, true);
  assert.equal(b.ventanaFin, 1_800_001_200n);
  assert.throws(() => estadoDeLente(datos, 2), /faltan/);
}

function actualizar() {
  const t = 1_800_000_000;
  const pct = (x) => (BigInt(Math.round(x * 100)) * 10n ** 18n) / 10_000n;
  const base = {
    responde: true, precio: 180n * E18, lectura: 0, desviacion: 0n, frenoHasta: 0n, ema: 180n * E18,
    cerradoGuardian: false, ventanaInicio: 0n, ventanaFin: 0n, umbral: pct(5),
  };
  const c = { publicado: false, ahoraS: t, ultimaS: t - 60, ultimoReintentoFrenoS: 0 };
  assert.equal(motivoActualizar({ ...base, lectura: 1, ema: 0n }, c), null);
  assert.equal(motivoActualizar({ ...base, cerradoGuardian: true, ema: 0n }, c), null);
  assert.equal(motivoActualizar({ ...base, responde: false, ema: 0n }, c), null);
  assert.equal(motivoActualizar({ ...base, ema: 0n }, c), 'iniciar la media');
  assert.equal(motivoActualizar(base, { ...c, publicado: true }), null);
  assert.match(motivoActualizar({ ...base, desviacion: pct(1) }, c) ?? '', /media \(separación del 1\.00 %\)/);
  assert.equal(motivoActualizar({ ...base, desviacion: pct(0.5) }, c), null);
  assert.match(motivoActualizar({ ...base, desviacion: pct(0.5) }, { ...c, ultimaS: t - REGLA.latidoActualizarS }) ?? '', /latido/);
  assert.equal(motivoActualizar({ ...base, desviacion: pct(0.2) }, { ...c, ultimaS: 0 }), null);
  assert.match(motivoActualizar({ ...base, desviacion: pct(6) }, c) ?? '', /^freno/);
  assert.match(motivoActualizar({ ...base, desviacion: pct(6), ventanaInicio: BigInt(t - 100), ventanaFin: BigInt(t + 200) }, c) ?? '', /^freno/);
  const frenado = { ...base, desviacion: pct(6), frenoHasta: BigInt(t + 600), ventanaInicio: BigInt(t + 600), ventanaFin: BigInt(t + 900) };
  assert.equal(motivoActualizar(frenado, c), null);
  assert.equal(motivoActualizar(frenado, { ...c, publicado: true }), 'el freno sigue al precio');
  assert.equal(motivoActualizar(frenado, { ...c, ahoraS: t + 900 }), 'fin del freno y de la exclusiva');
  assert.equal(motivoActualizar(frenado, { ...c, ahoraS: t + 960, ultimoReintentoFrenoS: t + 900 }), null);
  assert.equal(motivoActualizar(frenado, { ...c, ahoraS: t + 900 + REGLA.reintentoFrenoS, ultimoReintentoFrenoS: t + 900 }), 'fin del freno y de la exclusiva');
  assert.equal(motivoActualizar({ ...frenado, desviacion: pct(1) }, { ...c, publicado: true }), 'el freno sigue al precio');
}

firma();
rlpYAbi();
horario();
regla();
conversiones();
await fuentes();
pizarras();
lente();
actualizar();
console.log('pruebas del alimentador OK (firma, RLP y ABI, horario, regla, conversiones, fuentes, pizarras, lente y actualizar())');
