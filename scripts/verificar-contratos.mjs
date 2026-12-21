/**
 * Verifica en el explorador de Arc testnet (Blockscout) el código de todos los contratos del despliegue, para que
 * cualquiera, por ejemplo quien revise el grant, pueda leerlo junto a cada dirección.
 *
 * Saca de forge todo lo necesario, sin volver a compilar ni pedir nada a mano:
 *  - qué se creó y con qué initCode: el envío guardado (broadcast/PlataformaArc.s.sol/5042002/run-latest.json),
 *    incluidos los contratos que crearon las fábricas (additionalContracts);
 *  - qué contrato es cada uno: el artefacto de contracts/out cuyo bytecode de creación es el principio del initCode;
 *    lo que sobra son los argumentos del constructor;
 *  - la entrada estándar de solc: los metadatos del artefacto (ajustes exactos: via-IR, runs, evm de cada perfil) y
 *    los ficheros fuente, comprobando que su keccak256 es el de los metadatos (si un fuente ha cambiado, no se envía).
 * Lo envía con la API compatible con Etherscan de Blockscout (codeformat=solidity-standard-json-input) o, con
 * --sourcify, a Sourcify (que admite Arc testnet y busca solo la transacción de creación), y espera el resultado.
 * Solo lee de la cadena y del disco; no firma nada.
 *
 *   node scripts/verificar-contratos.mjs --simular     → enseña qué verificaría, sin enviar nada
 *   node scripts/verificar-contratos.mjs               → verifica en el explorador (Blockscout) los que falten
 *   node scripts/verificar-contratos.mjs --sourcify    → verifica en Sourcify los que falten
 *   node scripts/verificar-contratos.mjs --solo 0x…    → solo esa dirección (se combina con --sourcify)
 * Va despacio (8 s entre contratos; PAUSA_S lo cambia) porque el explorador limita las peticiones. Se puede cortar y
 * volver a lanzar cuando se quiera: salta los que ya están verificados.
 */
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';

import { keccak256 } from './lib/direccion.mjs';
import { ARC_TESTNET, RAIZ } from './lib/env.mjs';

const args = process.argv.slice(2);
const SIMULAR = args.includes('--simular');
const SOURCIFY = args.includes('--sourcify');
const URL_SOURCIFY = (process.env.SOURCIFY || 'https://sourcify.dev/server').replace(/\/$/, '');
const SOLO = args.includes('--solo') ? (args[args.indexOf('--solo') + 1] ?? '').toLowerCase() : null;
const EXPLORADOR = (process.env.EXPLORADOR || ARC_TESTNET.explorador).replace(/\/$/, '');
const API = `${EXPLORADOR}/api`;
// v0.4.2: la plataforma (PlataformaArc) y la v0.4 (V04Arc: EscudoH10X, fuentes y mercados en EURC).
const ENVIOS = ['PlataformaArc.s.sol', 'V04Arc.s.sol', 'DemoArc.s.sol']
  .map((s) => join(RAIZ, 'broadcast', s, String(ARC_TESTNET.chainId), 'run-latest.json'))
  .filter((r) => existsSync(r));
const SALIDA_FORGE = join(RAIZ, 'contracts', 'out');

const pausa = (ms) => new Promise((r) => setTimeout(r, ms));
const sin0x = (h) => String(h ?? '').replace(/^0x/, '').toLowerCase();

if (SOLO !== null && !/^0x[0-9a-f]{40}$/.test(SOLO)) {
  console.error('Uso: node scripts/verificar-contratos.mjs --solo 0x<dirección>');
  process.exit(1);
}
if (!ENVIOS.length) {
  console.error('✗ No está el envío de forge (broadcast/PlataformaArc.s.sol/5042002/run-latest.json).');
  process.exit(1);
}
if (!existsSync(SALIDA_FORGE)) {
  console.error('✗ No está contracts/out: compila antes (bash scripts/preparar.sh).');
  process.exit(1);
}

/* 1. Lo que se creó */
const creados = new Map(); // dirección → { initCode, tx: hash de la transacción que lo creó }
for (const t of ENVIOS.flatMap((r) => JSON.parse(readFileSync(r, 'utf8')).transactions ?? [])) {
  if (/^CREATE2?$/.test(t.transactionType ?? '') && t.contractAddress && t.transaction?.input) {
    creados.set(t.contractAddress.toLowerCase(), { initCode: sin0x(t.transaction.input), tx: t.hash ?? null });
  }
  for (const a of t.additionalContracts ?? []) {
    if (a.address && a.initCode) creados.set(a.address.toLowerCase(), { initCode: sin0x(a.initCode), tx: t.hash ?? null });
  }
}

/* 2. Los artefactos de forge con bytecode de creación */
function* jsons(dir) {
  for (const n of readdirSync(dir)) {
    const p = join(dir, n);
    if (statSync(p).isDirectory()) {
      if (n !== 'build-info') yield* jsons(p);
    } else if (n.endsWith('.json')) yield p;
  }
}
const artefactos = [];
for (const p of jsons(SALIDA_FORGE)) {
  let a;
  try {
    a = JSON.parse(readFileSync(p, 'utf8'));
  } catch {
    continue;
  }
  const creacion = sin0x(a.bytecode?.object);
  const meta = a.rawMetadata ? JSON.parse(a.rawMetadata) : a.metadata;
  if (creacion.length < 2 || !meta?.settings?.compilationTarget) continue;
  const [[ruta, nombre]] = Object.entries(meta.settings.compilationTarget);
  artefactos.push({ creacion, meta, ruta, nombre });
}
// Primero lo más largo (un prefijo más largo es más específico) y, a igualdad, lo de contracts/src o vendor antes que pruebas.
const peso = (a) => (/^contracts\/(src|vendor)\//.test(a.ruta) ? 0 : 1);
artefactos.sort((x, y) => y.creacion.length - x.creacion.length || peso(x) - peso(y));

function identificar(initCode) {
  const a = artefactos.find((x) => initCode.startsWith(x.creacion));
  return a ? { ...a, argumentos: initCode.slice(a.creacion.length) } : null;
}

/* 3. Entrada estándar de solc desde los metadatos, con los fuentes del disco comprobados */
function entradaEstandar(meta) {
  const sources = {};
  for (const [ruta, info] of Object.entries(meta.sources)) {
    const fichero = join(RAIZ, ruta);
    if (!existsSync(fichero)) throw new Error(`falta el fuente ${ruta}`);
    const contenido = readFileSync(fichero);
    if (info.keccak256 && '0x' + keccak256(contenido).toString('hex') !== info.keccak256.toLowerCase()) {
      throw new Error(`${ruta} ha cambiado desde la compilación del despliegue`);
    }
    sources[ruta] = { content: contenido.toString('utf8') };
  }
  const { compilationTarget, libraries = {}, ...ajustes } = meta.settings;
  const bibliotecas = {};
  for (const [clave, dir] of Object.entries(libraries)) {
    const i = clave.lastIndexOf(':');
    (bibliotecas[clave.slice(0, i)] ??= {})[clave.slice(i + 1)] = dir;
  }
  return {
    language: meta.language ?? 'Solidity',
    sources,
    settings: {
      ...ajustes,
      libraries: bibliotecas,
      outputSelection: { '*': { '*': ['abi', 'evm.bytecode.object', 'evm.deployedBytecode.object', 'metadata'] } },
    },
  };
}

/* 4. API de Blockscout (compatible con Etherscan) */
// El explorador limita las peticiones (HTTP 429): se va despacio y, si limita, se espera lo que pida (Retry-After) o
// 30 s, 1, 2, 4 y 5 min. Si aun así no deja, ese contrato queda para la siguiente ejecución.
const PAUSA_ENTRE_CONTRATOS_MS = Number(process.env.PAUSA_S || 8) * 1000;
const ESPERAS_429_S = [30, 60, 120, 240, 300];
async function peticion(url, init = {}) {
  for (let intento = 0; ; intento++) {
    let r;
    try {
      r = await fetch(url, { ...init, signal: AbortSignal.timeout(60_000) });
    } catch (e) {
      if (intento < 4) {
        await pausa(5000 * 2 ** intento);
        continue;
      }
      throw e;
    }
    if (r.status === 429 || r.status >= 500) {
      if (intento >= ESPERAS_429_S.length) throw new Error(`HTTP ${r.status} tras ${intento} esperas: vuelve a ejecutarlo más tarde`);
      const pide = Number(r.headers.get('retry-after'));
      const espera = Math.min(600, Math.max(Number.isFinite(pide) ? pide : 0, ESPERAS_429_S[intento]));
      console.log(`    … ${SOURCIFY ? 'Sourcify' : 'el explorador'} ${r.status === 429 ? 'limita las peticiones' : `responde HTTP ${r.status}`}: espero ${espera} s`);
      await pausa(espera * 1000);
      continue;
    }
    const texto = await r.text();
    let json = null;
    try {
      json = texto ? JSON.parse(texto) : null;
    } catch {
      json = null;
    }
    return { status: r.status, json, texto };
  }
}
async function api(params, cuerpo) {
  const url = `${API}?${new URLSearchParams(params)}`;
  const r = await peticion(url, cuerpo ? { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(cuerpo) } : {});
  if (!r.json) throw new Error(`respuesta que no es JSON (HTTP ${r.status}): ${r.texto.slice(0, 120)}`);
  return r.json;
}
async function yaVerificado(direccion) {
  const r = await api({ module: 'contract', action: 'getsourcecode', address: direccion });
  const x = Array.isArray(r.result) ? r.result[0] : null;
  return Boolean(x && x.SourceCode && x.SourceCode.length > 0);
}
async function verificar(direccion, id) {
  const entrada = entradaEstandar(id.meta);
  const r = await api(
    { module: 'contract', action: 'verifysourcecode' },
    {
      contractaddress: direccion,
      sourceCode: JSON.stringify(entrada),
      codeformat: 'solidity-standard-json-input',
      contractname: `${id.ruta}:${id.nombre}`,
      compilerversion: `v${id.meta.compiler.version}`,
      constructorArguements: id.argumentos,
      constructorArguments: id.argumentos,
    },
  );
  if (String(r.status) !== '1') {
    const m = `${r.message ?? ''} ${typeof r.result === 'string' ? r.result : ''}`.trim();
    if (/already verified/i.test(m)) return 'ya estaba verificado';
    throw new Error(m || JSON.stringify(r).slice(0, 200));
  }
  const guid = r.result;
  for (let s = 0; s < 180; s += 6) {
    await pausa(6000);
    const e = await api({ module: 'contract', action: 'checkverifystatus', guid });
    const texto = String(e.result ?? e.message ?? '');
    if (/pending|queue|in progress/i.test(texto)) continue;
    if (/pass|verified/i.test(texto) && !/fail|unable/i.test(texto)) return texto;
    throw new Error(texto || JSON.stringify(e).slice(0, 200));
  }
  throw new Error(`sigue en cola tras 3 min (guid ${guid}); vuelve a ejecutarlo más tarde`);
}

/* 4 bis. Sourcify (API v2) */
const CADENA = ARC_TESTNET.chainId;
async function yaEnSourcify(direccion) {
  const r = await peticion(`${URL_SOURCIFY}/v2/contract/${CADENA}/${direccion}`);
  return r.status === 200 && Boolean(r.json?.match || r.json?.runtimeMatch || r.json?.creationMatch);
}
async function verificarSourcify(direccion, id, tx) {
  const cuerpo = { stdJsonInput: entradaEstandar(id.meta), compilerVersion: id.meta.compiler.version, contractIdentifier: `${id.ruta}:${id.nombre}` };
  if (tx) cuerpo.creationTransactionHash = tx;
  const r = await peticion(`${URL_SOURCIFY}/v2/verify/${CADENA}/${direccion}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(cuerpo),
  });
  if (r.status === 409) return 'ya estaba verificado en Sourcify';
  const ticket = r.json?.verificationId;
  if (!ticket) throw new Error(`HTTP ${r.status}: ${r.json?.message ?? r.json?.customCode ?? r.texto.slice(0, 200)}`);
  for (let s = 0; s < 180; s += 5) {
    await pausa(5000);
    const e = await peticion(`${URL_SOURCIFY}/v2/verify/${ticket}`);
    if (!e.json?.isJobCompleted) continue;
    if (e.json.error) throw new Error(`${e.json.error.customCode ?? ''} ${e.json.error.message ?? ''}`.trim());
    const c = e.json.contract ?? {};
    if (!c.match && !c.runtimeMatch && !c.creationMatch) throw new Error('Sourcify no encontró coincidencia');
    return `${c.match ?? 'coincide'} (creación: ${c.creationMatch ?? '—'}, código desplegado: ${c.runtimeMatch ?? '—'})`;
  }
  throw new Error(`Sourcify sigue con ello tras 3 min (ticket ${ticket}); vuelve a ejecutarlo más tarde`);
}

/* 5. Recorrido */
const lista = [...creados].filter(([d]) => !SOLO || d === SOLO);
if (!lista.length) {
  console.error(SOLO ? `✗ ${SOLO} no está entre los contratos del despliegue.` : '✗ El envío no tiene contratos creados.');
  process.exit(1);
}
console.log(`${lista.length} contratos del despliegue · ${SOURCIFY ? `Sourcify (${URL_SOURCIFY})` : API}${SIMULAR ? ' · SIMULACIÓN (no envía nada)' : ''}\n`);
const cuenta = { hechos: 0, ya: 0, fallos: 0, desconocidos: 0 };
let indice = 0;
for (const [direccion, { initCode, tx }] of lista) {
  indice++;
  const id = identificar(initCode);
  if (!id) {
    console.log(`  ? ${direccion}: ningún artefacto de contracts/out coincide con su initCode`);
    cuenta.desconocidos++;
    continue;
  }
  const quien = `${id.nombre}${id.argumentos ? ` (${id.argumentos.length / 2} bytes de argumentos)` : ''}`;
  try {
    if (SIMULAR) {
      entradaEstandar(id.meta); // comprueba los fuentes
      console.log(`  · ${direccion} ${quien} · ${id.ruta} · solc ${id.meta.compiler.version}${id.meta.settings.evmVersion ? ` · ${id.meta.settings.evmVersion}` : ''}`);
      continue;
    }
    if (await (SOURCIFY ? yaEnSourcify(direccion) : yaVerificado(direccion))) {
      console.log(`  = ${indice}/${lista.length} ${direccion} ${id.nombre}: ya verificado`);
      cuenta.ya++;
      continue;
    }
    const r = SOURCIFY ? await verificarSourcify(direccion, id, tx) : await verificar(direccion, id);
    console.log(`  ✓ ${indice}/${lista.length} ${direccion} ${quien}: ${r}`);
    cuenta.hechos++;
  } catch (e) {
    console.log(`  ✗ ${direccion} ${quien}: ${e instanceof Error ? e.message : e}`);
    cuenta.fallos++;
  }
  await pausa(SIMULAR ? 0 : PAUSA_ENTRE_CONTRATOS_MS);
}
console.log(
  `\n${SIMULAR ? `Listos para verificar: ${lista.length - cuenta.desconocidos - cuenta.fallos}` : `Verificados ahora: ${cuenta.hechos} · ya lo estaban: ${cuenta.ya}`}` +
    ` · con problemas: ${cuenta.fallos} · sin identificar: ${cuenta.desconocidos}`,
);
if (!SIMULAR) console.log(SOURCIFY ? `Sourcify: https://repo.sourcify.dev/${CADENA}/<dirección>` : `Explorador: ${EXPLORADOR}/address/<dirección>`);
process.exit(cuenta.fallos || cuenta.desconocidos ? 1 : 0);
