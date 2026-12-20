/**
 * Instala Arc Foundry (arc-forge, arc-cast y arc-anvil: el Foundry de Circle con el comportamiento de Arc, como el
 * USDC nativo y su lista de bloqueo) solo para este usuario, sin tocar el Foundry normal:
 *   ~/.local/arc-foundry/<versión>/ y enlaces en ~/.local/bin
 * Descarga la última versión publicada en github.com/circlefin/arc-foundry y comprueba su SHA-256 antes de instalarla.
 *   node scripts/instalar-arc-foundry.mjs
 */
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, symlinkSync, unlinkSync, writeFileSync, appendFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

if (process.getuid && process.getuid() === 0) {
  console.error('No lo ejecutes como root: usa harc-shell.');
  process.exit(1);
}
const HOME = process.env.HOME;
const ARQ = { x64: 'x86_64-unknown-linux-gnu', arm64: 'aarch64-unknown-linux-gnu' }[process.arch];
if (process.platform !== 'linux' || !ARQ) {
  console.error(`Plataforma no prevista: ${process.platform} ${process.arch}`);
  process.exit(1);
}
const CABECERAS = { 'User-Agent': 'h10x-lend-arc', Accept: 'application/vnd.github+json' };

async function pedir(url, comoTexto = true) {
  const r = await fetch(url, { headers: CABECERAS, redirect: 'follow', signal: AbortSignal.timeout(120_000) });
  if (!r.ok) throw new Error(`${url}: HTTP ${r.status}`);
  return comoTexto ? r.text() : Buffer.from(await r.arrayBuffer());
}

const version = JSON.parse(await pedir('https://api.github.com/repos/circlefin/arc-foundry/releases/latest'));
const tag = version.tag_name;
const activos = version.assets ?? [];
const paquete = activos.find((a) => a.name.endsWith(`${ARQ}.tar.gz`) && !a.name.includes('man-'));
if (!paquete) {
  console.error(`La versión ${tag} no tiene paquete para ${ARQ}. Activos: ${activos.map((a) => a.name).join(', ')}`);
  process.exit(1);
}

// SHA-256: el de la API de GitHub (digest) y, si está, el del fichero .sha256 publicado; tienen que coincidir.
const esperados = new Set();
if (typeof paquete.digest === 'string' && paquete.digest.startsWith('sha256:')) esperados.add(paquete.digest.slice(7).toLowerCase());
const ficheroSha = activos.find((a) => a.name === `${paquete.name}.sha256`);
if (ficheroSha) {
  const h = (await pedir(ficheroSha.browser_download_url)).trim().split(/\s+/)[0].toLowerCase();
  if (/^[0-9a-f]{64}$/.test(h)) esperados.add(h);
}
if (esperados.size === 0) {
  console.error(`No hay SHA-256 publicado para ${paquete.name}: no se instala.`);
  process.exit(1);
}
if (esperados.size > 1) {
  console.error('El SHA-256 de la API y el del fichero .sha256 no coinciden: no se instala.');
  process.exit(1);
}
const esperado = [...esperados][0];

console.log(`Descargando ${paquete.name} (${tag})…`);
const datos = await pedir(paquete.browser_download_url, false);
const real = createHash('sha256').update(datos).digest('hex');
if (real !== esperado) {
  console.error(`SHA-256 distinto (${real} en vez de ${esperado}): no se instala.`);
  process.exit(1);
}
console.log(`SHA-256 comprobado: ${real}`);

const destino = join(HOME, '.local', 'arc-foundry', tag);
const temporal = mkdtempSync(join(tmpdir(), 'arc-foundry-'));
try {
  const tgz = join(temporal, paquete.name);
  writeFileSync(tgz, datos);
  mkdirSync(destino, { recursive: true });
  execFileSync('tar', ['-xzf', tgz, '-C', destino], { stdio: 'inherit' });
} finally {
  rmSync(temporal, { recursive: true, force: true });
}

/** Busca un ejecutable por nombre dentro del destino (el paquete puede traerlos en la raíz o en una carpeta). */
function buscar(dir, nombre) {
  for (const e of readdirSync(dir)) {
    const ruta = join(dir, e);
    const st = statSync(ruta);
    if (st.isDirectory()) {
      const r = buscar(ruta, nombre);
      if (r) return r;
    } else if (e === nombre && st.mode & 0o111) {
      return ruta;
    }
  }
  return null;
}

const bin = join(HOME, '.local', 'bin');
mkdirSync(bin, { recursive: true });
for (const herramienta of ['forge', 'cast', 'anvil']) {
  const ruta = buscar(destino, herramienta);
  if (!ruta) {
    console.error(`El paquete no trae ${herramienta}.`);
    process.exit(1);
  }
  const enlace = join(bin, `arc-${herramienta}`);
  if (existsSync(enlace)) unlinkSync(enlace);
  symlinkSync(ruta, enlace);
}
const lineaPath = 'export PATH="$HOME/.local/bin:$PATH"';
const perfil = join(HOME, '.profile');
if (!existsSync(perfil) || !readFileSync(perfil, 'utf8').split('\n').includes(lineaPath)) appendFileSync(perfil, `${lineaPath}\n`);

console.log(execFileSync(join(bin, 'arc-forge'), ['--version'], { encoding: 'utf8' }).trim());
console.log(`Arc Foundry ${tag} instalado en ${destino} (arc-forge, arc-cast y arc-anvil en ~/.local/bin).`);
