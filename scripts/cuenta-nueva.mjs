/**
 * Crea la cuenta de despliegue (o, con --alimentador, la del alimentador de precios) de Arc TESTNET de H10X Lend,
 * sin imprimir la clave. La genera `cast wallet new`
 * (Foundry), se comprueba aquí que es la de su dirección, se guarda en .env (permisos 600) y solo se enseña la
 * dirección.
 *   node scripts/cuenta-nueva.mjs                 → cuenta de despliegue, en .env
 *   node scripts/cuenta-nueva.mjs --alimentador   → cuenta del alimentador, en .env.alimentador (solo publica precios)
 */
import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join } from 'node:path';

import { direccionDeClave } from './lib/direccion.mjs';
import { ARC_TESTNET, RUTA_ENV, RUTA_ENV_ALIMENTADOR, crearEnv, existeEnv } from './lib/env.mjs';

const ALIMENTADOR = process.argv.includes('--alimentador');
const RUTA = ALIMENTADOR ? RUTA_ENV_ALIMENTADOR : RUTA_ENV;
const FICHERO = ALIMENTADOR ? '.env.alimentador' : '.env';
const QUIEN = ALIMENTADOR ? 'del alimentador de precios' : 'de despliegue';

if (process.getuid && process.getuid() === 0) {
  console.error('No lo ejecutes como root: usa harc-shell.');
  process.exit(1);
}
if (existeEnv(RUTA)) {
  console.error(`Ya hay un ${FICHERO}: no se crea otra cuenta ni se sobrescribe la clave.`);
  process.exit(1);
}

const castLocal = join(process.env.HOME ?? '', '.foundry', 'bin', 'cast');
const cast = existsSync(castLocal) ? castLocal : 'cast';
const salida = execFileSync(cast, ['wallet', 'new', '--json'], { encoding: 'utf8' });

/** Recorre el JSON y devuelve el primer valor de texto cuya clave cumpla `nombre` y cuyo valor cumpla `valor`. */
function buscar(nodo, nombre, valor) {
  if (Array.isArray(nodo)) {
    for (const x of nodo) {
      const r = buscar(x, nombre, valor);
      if (r) return r;
    }
  } else if (nodo && typeof nodo === 'object') {
    for (const [k, v] of Object.entries(nodo)) {
      if (typeof v === 'string' && nombre.test(k) && valor.test(v)) return v;
      const r = buscar(v, nombre, valor);
      if (r) return r;
    }
  }
  return null;
}

/** La forma de la salida sin ningún valor: cada tira hexadecimal larga se cambia por su longitud. */
const forma = (texto) =>
  texto.replace(/(0x)?[0-9a-fA-F]{16,}/g, (m) => `<${m.length} caracteres hex>`).replace(/[A-Za-z0-9+/=_-]{24,}/g, (m) => `<${m.length} caracteres>`);

let datos = null;
try {
  datos = JSON.parse(salida.slice(salida.search(/[[{]/)));
} catch {
  datos = null;
}
const claveCruda = datos && buscar(datos, /^(?!.*pub).*(priv|secret|key)/i, /^(0x)?[0-9a-fA-F]{1,64}$/);
const direccion = datos && buscar(datos, /addr/i, /^0x[0-9a-fA-F]{40}$/);
if (!claveCruda || !direccion) {
  console.error('La salida de cast wallet new no tiene el formato esperado. No se guarda nada.');
  console.error('Su forma, sin valores (pégamela):');
  console.error(forma(salida).slice(0, 800));
  process.exit(1);
}
// Con o sin 0x, y con los ceros de la izquierda que falten: una clave secp256k1 son 32 bytes.
const clave = '0x' + claveCruda.replace(/^0x/, '').padStart(64, '0').toLowerCase();
// La clave tiene que ser la de esa dirección: se calcula aquí, sin red, y si no coincide no se guarda nada.
let calculada = null;
try {
  calculada = direccionDeClave(clave);
} catch {
  calculada = null;
}
if (calculada !== direccion.toLowerCase()) {
  console.error('La clave que da cast no corresponde a la dirección que enseña. No se guarda nada.');
  process.exit(1);
}

crearEnv({ ARC_RED: 'testnet', ARC_RPC: ARC_TESTNET.rpc, ARC_CLAVE: clave, ARC_CUENTA: direccion }, RUTA);

console.log(`Cuenta ${QUIEN} de Arc TESTNET preparada.`);
console.log(`  Dirección: ${direccion}`);
console.log(`  Clave: guardada en ${FICHERO} (permisos 600). No se enseña.`);
console.log('');
if (ALIMENTADOR) {
  console.log('Su USDC para el gas se lo envía el despliegue (scripts/desplegar.sh).');
} else {
  console.log('Siguiente:');
  console.log(`  1. En ${ARC_TESTNET.grifo}, elige Arc Testnet y USDC, y pega esa dirección.`);
  console.log('  2. node scripts/cuenta-ver.mjs');
}
