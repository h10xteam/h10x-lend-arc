/**
 * Huellas del bytecode (primeros 128 bits del sha256 del bytecode desplegado), sin dependencias: node scripts/huellas.mjs
 * después de forge build.
 *
 * 1. Los contratos que no cambian respecto a h10x-lend v0.7.1 (Hedera) tienen que dar la misma huella que allí
 *    (contracts/huellas.json). Si alguno no coincide, ha cambiado el código o el compilador: no se despliega nada.
 *    Entre ellos están Morpho y el IRM, idénticos a los de la v0.1 y a los revisados por Morpho.
 * 2. Los que sí cambian para Arc (sin HTS) enseñan su huella nueva, para apuntarla en contracts/huellas.json cuando
 *    estén revisados.
 */
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const RAIZ = join(dirname(fileURLToPath(import.meta.url)), '..');
const ARTEFACTOS = join(RAIZ, 'contracts', 'out');
const NUEVOS_EN_ARC = [
  'LiquidadorSubasta.sol/LiquidadorSubasta',
  'PreLiquidacionSubasta.sol/PreLiquidacionSubasta',
  'FabricaPreLiquidacion.sol/FabricaPreLiquidacion',
];

function huella(artefacto) {
  const ruta = join(ARTEFACTOS, `${artefacto}.json`);
  if (!existsSync(ruta)) return null;
  const hex = JSON.parse(readFileSync(ruta, 'utf8')).deployedBytecode.object.replace(/^0x/, '');
  return createHash('sha256').update(Buffer.from(hex, 'hex')).digest('hex');
}

const nombre = (a) => a.split('/')[1].padEnd(22);
const esperadas = JSON.parse(readFileSync(join(RAIZ, 'contracts', 'huellas.json'), 'utf8'));
let distintas = 0;

console.log('Iguales que lo revisado (Hedera v0.7.1 y, los tres de Arc, la v0.1.1):');
for (const [artefacto, esperada] of Object.entries(esperadas)) {
  const real = huella(artefacto);
  if (real === null) {
    console.log(`✗ ${nombre(artefacto)} no está compilado (forge build)`);
    distintas++;
    continue;
  }
  const ok = esperada.length >= 32 && real.slice(0, esperada.length) === esperada;
  if (!ok) distintas++;
  console.log(`${ok ? '✓' : '✗'} ${nombre(artefacto)} ${real.slice(0, 16)}${ok ? '' : ` (se esperaba ${esperada.slice(0, 16)})`}`);
}

console.log('\nNuevos para Arc (apúntalos en contracts/huellas.json cuando estén revisados):');
for (const artefacto of NUEVOS_EN_ARC) {
  if (artefacto in esperadas) continue;
  const real = huella(artefacto);
  console.log(`· ${nombre(artefacto)} ${real === null ? 'no está compilado (forge build)' : real.slice(0, 32)}`);
}

if (distintas) {
  console.log('\nATENCIÓN: hay contratos distintos de los revisados. No despliegues nada y pega esta salida.');
  process.exit(1);
}
console.log('\nHuellas: todo es byte a byte lo revisado (Morpho, idéntico al de la v0.1).');
