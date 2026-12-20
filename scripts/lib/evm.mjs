/**
 * Lo mínimo para hablar con Arc sin dependencias: RPC con reintentos, ABI de las pocas funciones que se usan, RLP y
 * firma secp256k1 (RFC 6979, s baja) de transacciones EIP-1559. Lo usan el alimentador y la recarga de su gas.
 *
 * La firma es aritmética de curva con BigInt, sin tiempo constante: vale para una cuenta de testnet que firma en su
 * propia caja del VPS, no para guardar fondos de verdad. Antes de enviar, se recupera el firmante de la propia firma y
 * se compara con la dirección que da node:crypto (createECDH): si no coincide, no se envía.
 */
import { createECDH, createHmac } from 'node:crypto';

import { direccionDeClave, keccak256 } from './direccion.mjs';

/* SECP256K1 */

const P = 0xfffffffffffffffffffffffffffffffffffffffffffffffffffffffefffffc2fn;
const N = 0xfffffffffffffffffffffffffffffffebaaedce6af48a03bbfd25e8cd0364141n;
const G = [
  0x79be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798n,
  0x483ada7726a3c4655da4fbfc0e1108a8fd17b448a68554199c47d08ffb10d4b8n,
];
const INFINITO = [0n, 1n, 0n];

const mod = (a, m = P) => {
  const r = a % m;
  return r >= 0n ? r : r + m;
};
function inv(a, m = P) {
  let [r0, r1] = [mod(a, m), m];
  let [s0, s1] = [1n, 0n];
  while (r1 !== 0n) {
    const q = r0 / r1;
    [r0, r1] = [r1, r0 - q * r1];
    [s0, s1] = [s1, s0 - q * s1];
  }
  if (r0 !== 1n) throw new Error('sin inverso');
  return mod(s0, m);
}
function potencia(b, e, m = P) {
  let r = 1n;
  b = mod(b, m);
  while (e > 0n) {
    if (e & 1n) r = (r * b) % m;
    b = (b * b) % m;
    e >>= 1n;
  }
  return r;
}

// Coordenadas jacobianas (X, Y, Z); a = 0 en secp256k1.
function doblar([X, Y, Z]) {
  if (Z === 0n || Y === 0n) return INFINITO;
  const YY = mod(Y * Y);
  const S = mod(4n * X * YY);
  const M = mod(3n * X * X);
  const X3 = mod(M * M - 2n * S);
  return [X3, mod(M * (S - X3) - 8n * YY * YY), mod(2n * Y * Z)];
}
function sumar(p, q) {
  if (p[2] === 0n) return q;
  if (q[2] === 0n) return p;
  const [X1, Y1, Z1] = p;
  const [X2, Y2, Z2] = q;
  const Z1Z1 = mod(Z1 * Z1);
  const Z2Z2 = mod(Z2 * Z2);
  const U1 = mod(X1 * Z2Z2);
  const U2 = mod(X2 * Z1Z1);
  const S1 = mod(Y1 * Z2 * Z2Z2);
  const S2 = mod(Y2 * Z1 * Z1Z1);
  if (U1 === U2) return S1 === S2 ? doblar(p) : INFINITO;
  const H = mod(U2 - U1);
  const R = mod(S2 - S1);
  const HH = mod(H * H);
  const HHH = mod(H * HH);
  const V = mod(U1 * HH);
  const X3 = mod(R * R - HHH - 2n * V);
  return [X3, mod(R * (V - X3) - S1 * HHH), mod(Z1 * Z2 * H)];
}
function multiplicar(k, [x, y]) {
  let r = INFINITO;
  let a = [x, y, 1n];
  while (k > 0n) {
    if (k & 1n) r = sumar(r, a);
    a = doblar(a);
    k >>= 1n;
  }
  return r;
}
function afin([X, Y, Z]) {
  if (Z === 0n) throw new Error('punto en el infinito');
  const zi = inv(Z);
  const zi2 = mod(zi * zi);
  return [mod(X * zi2), mod(Y * zi2 * zi)];
}

const aEntero = (bytes) => BigInt('0x' + (Buffer.from(bytes).toString('hex') || '0'));
const a32 = (n) => Buffer.from(n.toString(16).padStart(64, '0'), 'hex');

/** Valores k deterministas de RFC 6979 con HMAC-SHA256 (hash de 32 bytes, clave como entero), en orden. */
function* kRfc6979(hash, d) {
  const x = a32(d);
  const h = a32(aEntero(hash) % N);
  let V = Buffer.alloc(32, 1);
  let K = Buffer.alloc(32, 0);
  const hmac = (k, ...partes) => createHmac('sha256', k).update(Buffer.concat(partes)).digest();
  K = hmac(K, V, Buffer.from([0]), x, h);
  V = hmac(K, V);
  K = hmac(K, V, Buffer.from([1]), x, h);
  V = hmac(K, V);
  for (;;) {
    V = hmac(K, V);
    const k = aEntero(V);
    if (k >= 1n && k < N) yield k;
    K = hmac(K, V, Buffer.from([0]));
    V = hmac(K, V);
  }
}

/** Firma un hash de 32 bytes. Devuelve r, s (s baja, EIP-2) y la paridad de y (0 o 1). */
export function firmarHash(hash, claveHex) {
  const d = BigInt(claveHex);
  if (d <= 0n || d >= N) throw new Error('clave fuera de rango');
  const z = aEntero(hash) % N;
  for (const k of kRfc6979(hash, d)) {
    const [Rx, Ry] = afin(multiplicar(k, G));
    const r = Rx % N;
    if (r === 0n) continue;
    let s = mod(inv(k, N) * (z + r * d), N);
    if (s === 0n) continue;
    let paridad = Number(Ry & 1n) | (Rx >= N ? 2 : 0);
    if (s > N / 2n) {
      s = N - s;
      paridad ^= 1;
    }
    if (paridad > 1) continue; // r ≥ N: prácticamente imposible; no representable en yParity
    return { r, s, paridad };
  }
}

/** Dirección (minúsculas) que firmó `hash` con (r, s, paridad). */
export function recuperarDireccion(hash, { r, s, paridad }) {
  if (r <= 0n || r >= N || s <= 0n || s >= N) throw new Error('firma fuera de rango');
  const x = r;
  const alfa = mod(x * x * x + 7n);
  let y = potencia(alfa, (P + 1n) / 4n);
  if (mod(y * y) !== alfa) throw new Error('r no es de la curva');
  if (Number(y & 1n) !== (paridad & 1)) y = P - y;
  const z = aEntero(hash) % N;
  const ri = inv(r, N);
  const u1 = mod(-z * ri, N);
  const u2 = mod(s * ri, N);
  const [qx, qy] = afin(sumar(multiplicar(u1, G), multiplicar(u2, [x, y])));
  const publica = Buffer.concat([a32(qx), a32(qy)]);
  return '0x' + keccak256(publica).subarray(12).toString('hex');
}

/** Clave pública sin comprimir (65 bytes) de una clave privada, por node:crypto: sirve para las pruebas. */
export function publicaDeClave(claveHex) {
  const e = createECDH('secp256k1');
  e.setPrivateKey(Buffer.from(claveHex.replace(/^0x/, '').padStart(64, '0'), 'hex'));
  return e.getPublicKey();
}

/* RLP */

/** Bytes de un valor para RLP: Buffer tal cual, enteros en big-endian mínimo (0 → vacío), '0x…' como bytes. */
function bytesRlp(v) {
  if (Buffer.isBuffer(v) || v instanceof Uint8Array) return Buffer.from(v);
  if (typeof v === 'number') v = BigInt(v);
  if (typeof v === 'bigint') {
    if (v < 0n) throw new Error('RLP: entero negativo');
    if (v === 0n) return Buffer.alloc(0);
    const h = v.toString(16);
    return Buffer.from(h.length % 2 ? '0' + h : h, 'hex');
  }
  if (typeof v === 'string') {
    if (!/^0x([0-9a-fA-F]{2})*$/.test(v)) throw new Error(`RLP: «${v.slice(0, 20)}» no es hexadecimal con 0x`);
    return Buffer.from(v.slice(2), 'hex');
  }
  throw new Error('RLP: tipo no soportado');
}
function cabecera(largo, base) {
  if (largo < 56) return Buffer.from([base + largo]);
  const l = bytesRlp(BigInt(largo));
  return Buffer.concat([Buffer.from([base + 55 + l.length]), l]);
}
export function rlp(v) {
  if (Array.isArray(v)) {
    const cuerpo = Buffer.concat(v.map(rlp));
    return Buffer.concat([cabecera(cuerpo.length, 0xc0), cuerpo]);
  }
  const b = bytesRlp(v);
  if (b.length === 1 && b[0] < 0x80) return b;
  return Buffer.concat([cabecera(b.length, 0x80), b]);
}

/** Decodifica RLP (para las pruebas y para comprobar lo firmado). Devuelve Buffers y listas. */
export function desRlp(buf) {
  const [v, resto] = leerRlp(Buffer.from(buf));
  if (resto.length) throw new Error('RLP: sobran bytes');
  return v;
}
function leerRlp(b) {
  const p = b[0];
  if (p < 0x80) return [b.subarray(0, 1), b.subarray(1)];
  const largo = (ini, n) => [ini + n, aEnteroNum(b.subarray(1, 1 + n))];
  let ini;
  let l;
  if (p < 0xb8) [ini, l] = [1, p - 0x80];
  else if (p < 0xc0) [ini, l] = largo(1, p - 0xb7);
  else if (p < 0xf8) [ini, l] = [1, p - 0xc0];
  else [ini, l] = largo(1, p - 0xf7);
  const cuerpo = b.subarray(ini, ini + l);
  if (cuerpo.length !== l) throw new Error('RLP: corto');
  if (p < 0xc0) return [cuerpo, b.subarray(ini + l)];
  const lista = [];
  let r = cuerpo;
  while (r.length) {
    const [x, s] = leerRlp(r);
    lista.push(x);
    r = s;
  }
  return [lista, b.subarray(ini + l)];
}
const aEnteroNum = (b) => Number(aEntero(b));

/* TRANSACCIONES */

/**
 * Transacción EIP-1559 firmada. tx: { chainId, nonce, maxPriorityFeePerGas, maxFeePerGas, gas, to, value, data }.
 * Devuelve { crudo, hash, desde } (desde: el firmante recuperado de la propia firma).
 */
export function firmarEip1559(tx, claveHex) {
  const campos = [
    BigInt(tx.chainId),
    BigInt(tx.nonce),
    BigInt(tx.maxPriorityFeePerGas),
    BigInt(tx.maxFeePerGas),
    BigInt(tx.gas),
    tx.to ? tx.to.toLowerCase() : '0x',
    BigInt(tx.value ?? 0n),
    tx.data ?? '0x',
    [],
  ];
  const aFirmar = Buffer.concat([Buffer.from([2]), rlp(campos)]);
  const hashFirma = keccak256(aFirmar);
  const f = firmarHash(hashFirma, claveHex);
  const crudo = Buffer.concat([Buffer.from([2]), rlp([...campos, BigInt(f.paridad), f.r, f.s])]);
  return { crudo: '0x' + crudo.toString('hex'), hash: '0x' + keccak256(crudo).toString('hex'), desde: recuperarDireccion(hashFirma, f) };
}

/** Transacción heredada con EIP-155 (solo para la prueba con el vector oficial del EIP). */
export function firmarEip155(tx, claveHex) {
  const campos = [BigInt(tx.nonce), BigInt(tx.gasPrice), BigInt(tx.gas), tx.to.toLowerCase(), BigInt(tx.value ?? 0n), tx.data ?? '0x'];
  const hashFirma = keccak256(rlp([...campos, BigInt(tx.chainId), 0n, 0n]));
  const f = firmarHash(hashFirma, claveHex);
  const v = BigInt(f.paridad) + 35n + 2n * BigInt(tx.chainId);
  return { crudo: '0x' + rlp([...campos, v, f.r, f.s]).toString('hex'), hashFirma: '0x' + hashFirma.toString('hex') };
}

/* ABI (solo lo que se usa) */

export const selector = (firma) => keccak256(Buffer.from(firma)).subarray(0, 4).toString('hex');
const palabra = (v) => {
  const n = typeof v === 'string' ? BigInt(v) : BigInt(v);
  if (n < 0n || n >= 1n << 256n) throw new Error('ABI: fuera de uint256');
  return n.toString(16).padStart(64, '0');
};
const listaEstatica = (xs) => palabra(xs.length) + xs.map(palabra).join('');

/** f(uint256[]) o f(address[]) o f(bytes32[]): un único array dinámico. */
export const llamadaConLista = (firma, xs) => '0x' + selector(firma) + palabra(0x20) + listaEstatica(xs);
/** f(address, bytes32[]). */
export const llamadaDireccionYLista = (firma, dir, xs) => '0x' + selector(firma) + palabra(dir) + palabra(0x40) + listaEstatica(xs);

function palabras(hex) {
  const h = hex.replace(/^0x/, '');
  if (h.length % 64) throw new Error('ABI: respuesta mal alineada');
  return Array.from({ length: h.length / 64 }, (_, i) => BigInt('0x' + h.slice(i * 64, (i + 1) * 64)));
}
function listaEn(ws, desplazamiento) {
  const i = Number(desplazamiento / 32n);
  const n = Number(ws[i]);
  if (i + 1 + n > ws.length) throw new Error('ABI: lista más larga que la respuesta');
  return ws.slice(i + 1, i + 1 + n);
}
/** Respuesta de un único uint256[]. */
export const decodificarLista = (hex) => {
  const ws = palabras(hex);
  return listaEn(ws, ws[0]);
};
/** Respuesta de (uint256[], uint256[]). */
export const decodificarDosListas = (hex) => {
  const ws = palabras(hex);
  return [listaEn(ws, ws[0]), listaEn(ws, ws[1])];
};

const ERRORES = Object.fromEntries(
  [
    'SoloOwner()',
    'DireccionCero()',
    'SoloSubastador()',
    // v0.4: EscudoH10X y H10X Oracle (lo que puede devolver proteger()).
    'Sano(uint256)',
    'SinPresupuesto()',
    'SinDeuda()',
    'SinMercado()',
    'ParametrosInvalidos()',
    'MercadoCerrado()',
    'FuentesEnDesacuerdo()',
    'SinIniciar()',
    'Frenado(uint256)',
    'SoloSubasta(uint256)',
    'EventoCorporativo(uint256)',
    'CerradoPorGuardian()',
  ].map((f) => [selector(f), f]),
);
/** Texto legible de los datos de un revert. */
export function motivoRevert(datos) {
  if (!datos || typeof datos !== 'string' || datos.length < 10) return null;
  const sel = datos.slice(2, 10);
  if (sel === '08c379a0') {
    try {
      const ws = datos.slice(10);
      const largo = Number(BigInt('0x' + ws.slice(64, 128)));
      return Buffer.from(ws.slice(128, 128 + largo * 2), 'hex').toString('utf8');
    } catch {
      return 'Error(string)';
    }
  }
  return ERRORES[sel] ?? `error 0x${sel}`;
}

/* RPC */

const pausa = (ms) => new Promise((r) => setTimeout(r, ms));

/** Cliente JSON-RPC: espera y repite si el RPC limita peticiones o la red falla (hasta ~1 min). */
export function clienteRpc(url, { esperaMs = 0 } = {}) {
  return async function llamar(method, params = []) {
    for (let intento = 0; ; intento++) {
      if (esperaMs) await pausa(esperaMs);
      let j;
      try {
        const r = await fetch(url, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
          signal: AbortSignal.timeout(20_000),
        });
        if (r.status === 429) throw new Error('rate limit (HTTP 429)');
        j = await r.json();
      } catch (e) {
        if (intento < 5) {
          await pausa(1000 * 2 ** intento);
          continue;
        }
        throw e;
      }
      if (j.error) {
        if (/rate limit|too many/i.test(j.error.message ?? '') && intento < 5) {
          await pausa(1000 * 2 ** intento);
          continue;
        }
        const e = new Error(`${method}: ${j.error.message}${motivoRevert(j.error.data) ? ` (${motivoRevert(j.error.data)})` : ''}`);
        e.datos = j.error.data;
        throw e;
      }
      return j.result;
    }
  };
}

/**
 * Cuenta que firma y envía por un RPC: estima el gas, pone las tarifas, firma, comprueba el firmante, envía y espera el
 * recibo. maxGwei: si la tarifa pasa de esto, no envía (lanza un error que dice cuánto pedía la red).
 */
export function cuentaArc({ rpc, chainId, claveHex, maxGwei = 1500 }) {
  const direccion = direccionDeClave(claveHex);
  async function tarifas() {
    const bloque = await rpc('eth_getBlockByNumber', ['latest', false]);
    const base = BigInt(bloque?.baseFeePerGas ?? (await rpc('eth_gasPrice', [])));
    let propina;
    try {
      propina = BigInt(await rpc('eth_maxPriorityFeePerGas', []));
    } catch {
      propina = 1_000_000_000n;
    }
    return { maxPriorityFeePerGas: propina, maxFeePerGas: base * 2n + propina, base };
  }
  return {
    direccion,
    async saldo() {
      return BigInt(await rpc('eth_getBalance', [direccion, 'latest']));
    },
    /** Envía { to, data, value } y espera el recibo. Devuelve { hash, ok, gas, coste } (coste en wei de USDC nativo). */
    async enviar({ to, data = '0x', value = 0n }, { esperaS = 90 } = {}) {
      const t = await tarifas();
      if (t.base > BigInt(maxGwei) * 10n ** 9n) {
        throw new Error(`gas a ${Number(t.base / 10n ** 6n) / 1000} gwei, por encima del tope de ${maxGwei}: no envío`);
      }
      const estimado = BigInt(await rpc('eth_estimateGas', [{ from: direccion, to, data, value: '0x' + BigInt(value).toString(16) }]));
      const nonce = BigInt(await rpc('eth_getTransactionCount', [direccion, 'pending']));
      const tx = { chainId, nonce, ...t, gas: (estimado * 13n) / 10n + 10_000n, to, value: BigInt(value), data };
      const firmada = firmarEip1559(tx, claveHex);
      if (firmada.desde !== direccion) throw new Error('la firma no recupera la dirección de la cuenta: no envío');
      const hash = await rpc('eth_sendRawTransaction', [firmada.crudo]);
      for (let s = 0; s < esperaS; s++) {
        await pausa(1000);
        const r = await rpc('eth_getTransactionReceipt', [hash]);
        if (r) {
          const gas = BigInt(r.gasUsed);
          const precio = BigInt(r.effectiveGasPrice ?? t.maxFeePerGas);
          return { hash, ok: r.status === '0x1', gas, coste: gas * precio, bloque: Number(r.blockNumber) };
        }
      }
      throw new Error(`sin recibo en ${esperaS} s (${hash})`);
    },
  };
}

/** USDC nativo de Arc (18 decimales) → texto con 4 decimales. */
export const usdcNativo = (wei) => (Number(BigInt(wei) / 10n ** 12n) / 1e6).toFixed(4);
