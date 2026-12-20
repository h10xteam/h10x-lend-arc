/**
 * El .env de la cuenta de despliegue de Arc TESTNET: se crea con permisos 600 y solo se lee si nadie más puede.
 * La clave nunca se imprime.
 */
import { existsSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

export const RAIZ = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
export const RUTA_ENV = join(RAIZ, '.env');
/** Cuenta del alimentador de precios: solo publica en sus dos pizarras. Clave aparte, en su propio fichero. */
export const RUTA_ENV_ALIMENTADOR = join(RAIZ, '.env.alimentador');

export const ARC_TESTNET = {
  chainId: 5042002,
  rpc: 'https://rpc.testnet.arc.io',
  explorador: 'https://explorer.testnet.arc.io',
  grifo: 'https://faucet.circle.com',
  usdc: '0x3600000000000000000000000000000000000000',
};

export function existeEnv(ruta = RUTA_ENV) {
  return existsSync(ruta);
}

export function crearEnv(valores, ruta = RUTA_ENV) {
  const texto = Object.entries(valores).map(([k, v]) => `${k}=${v}`).join('\n') + '\n';
  writeFileSync(ruta, texto, { mode: 0o600, flag: 'wx' }); // wx: falla si ya existe
}

export function leerEnv(ruta = RUTA_ENV) {
  const nombre = ruta === RUTA_ENV ? '.env' : '.env.alimentador';
  const orden = ruta === RUTA_ENV ? 'node scripts/cuenta-nueva.mjs' : 'node scripts/cuenta-nueva.mjs --alimentador';
  if (!existeEnv(ruta)) throw new Error(`No hay ${nombre}: crea antes la cuenta con ${orden}`);
  const modo = statSync(ruta).mode & 0o777;
  if (modo & 0o077) throw new Error(`${nombre} tiene permisos ${modo.toString(8)}: tienen que ser 600 (chmod 600 ${nombre})`);
  const valores = {};
  for (const linea of readFileSync(ruta, 'utf8').split('\n')) {
    const m = linea.match(/^([A-Z0-9_]+)=(.*)$/);
    if (m) valores[m[1]] = m[2].trim();
  }
  if (valores.ARC_RED !== 'testnet') throw new Error('Este .env no es de Arc testnet: no sigo.');
  return valores;
}
