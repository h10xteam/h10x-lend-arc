/**
 * Dirección EVM de una clave privada secp256k1, sin dependencias: la clave pública sale de node:crypto y el hash es
 * Keccak-256 (el de Ethereum, que no es el SHA3-256 de node:crypto). Sirve para comprobar que la clave que se guarda
 * es la de la dirección que se enseña.
 */
import { createECDH } from 'node:crypto';

const MASCARA = (1n << 64n) - 1n;
const RC = [
  0x0000000000000001n, 0x0000000000008082n, 0x800000000000808an, 0x8000000080008000n, 0x000000000000808bn,
  0x0000000080000001n, 0x8000000080008081n, 0x8000000000008009n, 0x000000000000008an, 0x0000000000000088n,
  0x0000000080008009n, 0x000000008000000an, 0x000000008000808bn, 0x800000000000008bn, 0x8000000000008089n,
  0x8000000000008003n, 0x8000000000008002n, 0x8000000000000080n, 0x000000000000800an, 0x800000008000000an,
  0x8000000080008081n, 0x8000000000008080n, 0x0000000080000001n, 0x8000000080008008n,
];
const ROT = [
  [0, 36, 3, 41, 18], [1, 44, 10, 45, 2], [62, 6, 43, 15, 61], [28, 55, 25, 21, 56], [27, 20, 39, 8, 14],
];
const rotl = (x, n) => (n === 0 ? x : ((x << BigInt(n)) | (x >> BigInt(64 - n))) & MASCARA);

function keccakF(a) {
  for (let ronda = 0; ronda < 24; ronda++) {
    const c = [0, 1, 2, 3, 4].map((x) => a[x][0] ^ a[x][1] ^ a[x][2] ^ a[x][3] ^ a[x][4]);
    for (let x = 0; x < 5; x++) {
      const d = c[(x + 4) % 5] ^ rotl(c[(x + 1) % 5], 1);
      for (let y = 0; y < 5; y++) a[x][y] ^= d;
    }
    const b = [...Array(5)].map(() => Array(5).fill(0n));
    for (let x = 0; x < 5; x++) for (let y = 0; y < 5; y++) b[y][(2 * x + 3 * y) % 5] = rotl(a[x][y], ROT[x][y]);
    for (let x = 0; x < 5; x++) for (let y = 0; y < 5; y++) a[x][y] = b[x][y] ^ (~b[(x + 1) % 5][y] & MASCARA & b[(x + 2) % 5][y]);
    a[0][0] ^= RC[ronda];
  }
}

export function keccak256(bytes) {
  const tasa = 136;
  const datos = [...bytes, 0x01];
  while (datos.length % tasa !== 0) datos.push(0);
  datos[datos.length - 1] |= 0x80;
  const a = [...Array(5)].map(() => Array(5).fill(0n));
  for (let i = 0; i < datos.length; i += tasa) {
    for (let j = 0; j < tasa / 8; j++) {
      let carril = 0n;
      for (let k = 7; k >= 0; k--) carril = (carril << 8n) | BigInt(datos[i + j * 8 + k]);
      a[j % 5][Math.floor(j / 5)] ^= carril;
    }
    keccakF(a);
  }
  const salida = [];
  for (let j = 0; j < 4; j++) {
    let carril = a[j % 5][Math.floor(j / 5)];
    for (let k = 0; k < 8; k++) {
      salida.push(Number(carril & 0xffn));
      carril >>= 8n;
    }
  }
  return Buffer.from(salida);
}

/** Dirección (en minúsculas, con 0x) de una clave privada de 32 bytes en hexadecimal con 0x. */
export function direccionDeClave(claveHex) {
  const ecdh = createECDH('secp256k1');
  ecdh.setPrivateKey(Buffer.from(claveHex.replace(/^0x/, ''), 'hex'));
  const publica = ecdh.getPublicKey(); // 65 bytes: 0x04 ‖ x ‖ y
  return '0x' + keccak256(publica.subarray(1)).subarray(12).toString('hex');
}
