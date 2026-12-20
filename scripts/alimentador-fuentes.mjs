/**
 * Busca y comprueba las fuentes del alimentador de precios (una vez, antes de arrancarlo). Solo lectura, sin claves:
 *  1. Chainlink: baja la lista oficial de feeds de Arbitrum (la que usa docs.chain.link), elige el feed «<VALOR> / USD»
 *     de cada valor y comprueba en la propia red de Arbitrum que su description() y sus decimales coinciden y que tiene
 *     precio.
 *  2. SODAX: lee la última vela de 1 minuto de su oráculo para cada valor.
 *  3. Compara las dos fuentes y guarda la elección en deployments/alimentador-fuentes.json (direcciones públicas).
 * Los valores salen de deployments/arc-testnet.json (los mercados desplegados en Arc).
 *
 *   node scripts/alimentador-fuentes.mjs
 *
 * El alimentador solo usa lo que quede en ese fichero: si una dirección cambia, hay que volver a ejecutar esto.
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { LISTA_CHAINLINK_ARBITRUM, RPC_ARBITRUM, difBps, leerChainlink, leerSodax, usd18 } from './lib/alimentador.mjs';
import { RAIZ } from './lib/env.mjs';

const RUTA_DESPLIEGUE = join(RAIZ, 'deployments', 'arc-testnet.json');
const RUTA = join(RAIZ, 'deployments', 'alimentador-fuentes.json');

async function rpc(metodo, params) {
  const r = await fetch(RPC_ARBITRUM, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: metodo, params }),
    signal: AbortSignal.timeout(20_000),
  });
  const j = await r.json();
  if (!j.result) throw new Error(j.error?.message ?? `RPC de Arbitrum: HTTP ${r.status}`);
  return j.result;
}

/** Decodifica un string de ABI. */
function texto(hex) {
  const h = hex.slice(2);
  const len = Number(BigInt(`0x${h.slice(64, 128)}`));
  return Buffer.from(h.slice(128, 128 + len * 2), 'hex').toString('utf8');
}

const pedir = (u, i) => fetch(u, { ...i, signal: AbortSignal.timeout(20_000) });

if (!existsSync(RUTA_DESPLIEGUE)) {
  console.error('✗ No hay deployments/arc-testnet.json: despliega antes la plataforma.');
  process.exit(1);
}
const valores = JSON.parse(readFileSync(RUTA_DESPLIEGUE, 'utf8')).mercados.map((m) => m.valor);
const ahora = Math.floor(Date.now() / 1000);
console.log(`Lista de feeds de Chainlink: ${LISTA_CHAINLINK_ARBITRUM}`);
const r = await fetch(LISTA_CHAINLINK_ARBITRUM, { signal: AbortSignal.timeout(30_000) });
if (!r.ok) {
  console.error(`✗ No se pudo bajar la lista de Chainlink: HTTP ${r.status}`);
  process.exit(1);
}
const lista = await r.json();
console.log(`   ${lista.length} entradas`);

const config = {};
let problemas = 0;
let avisos = 0;
for (const valor of valores) {
  console.log(`\n${valor}`);
  config[valor] = { chainlink: null, sodax: null };

  // 1. Chainlink
  const candidatos = lista.filter(
    (e) => e.proxyAddress && typeof e.name === 'string' && e.name.replace(/\s/g, '').toUpperCase() === `${valor}/USD` && !/stream/i.test(e.name),
  );
  for (const c of candidatos) {
    console.log(`   candidato: «${c.name}» ${c.proxyAddress} · ${c.docs?.assetClass ?? '?'} · horario ${c.docs?.marketHours ?? '?'} · desviación ${c.threshold ?? '?'} % · latido ${c.heartbeat ?? '?'}`);
  }
  const elegido = candidatos.length === 1 ? candidatos[0] : candidatos.find((c) => c.name === `${valor} / USD` && !c.docs?.hidden);
  if (!elegido?.proxyAddress) {
    console.log(`   ! Chainlink: ${candidatos.length ? 'varios candidatos y ninguno claro' : 'no hay feed'} para ${valor}/USD en Arbitrum (este mercado usará solo SODAX)`);
  } else {
    const proxy = elegido.proxyAddress.toLowerCase();
    try {
      if (!/^0x[0-9a-f]{40}$/.test(proxy)) throw new Error('dirección inválida en la lista');
      const descripcion = texto(await rpc('eth_call', [{ to: proxy, data: '0x7284e416' }, 'latest']));
      const decimales = Number(BigInt(await rpc('eth_call', [{ to: proxy, data: '0x313ce567' }, 'latest'])));
      const lectura = await leerChainlink(pedir, RPC_ARBITRUM, proxy, decimales, ahora);
      const bien = descripcion.replace(/\s/g, '').toUpperCase() === `${valor}/USD` && (elegido.decimals === undefined || elegido.decimals === decimales);
      if (!bien) throw new Error(`description() = «${descripcion}», decimales ${decimales} (la lista dice ${elegido.decimals})`);
      config[valor].chainlink = {
        proxy,
        decimales,
        descripcion,
        desviacion: elegido.threshold !== undefined ? `${elegido.threshold} %` : undefined,
        latido: elegido.heartbeat !== undefined ? String(elegido.heartbeat) : undefined,
      };
      const edad = lectura ? `${Math.round((ahora - lectura.fechaFuente) / 60)} min` : 'sin ronda reciente';
      console.log(`   ✓ Chainlink ${proxy} · «${descripcion}» · ${decimales} decimales · ${lectura ? `$${usd18(lectura.precio18)}` : '—'} (${edad})`);
    } catch (e) {
      console.log(`   ✗ Chainlink ${proxy}: ${e instanceof Error ? e.message : e} (no se usa)`);
      avisos++;
    }
  }

  // 2. SODAX
  try {
    const s = await leerSodax(pedir, valor, ahora);
    config[valor].sodax = { simbolo: valor };
    console.log(`   ✓ SODAX ${valor}: ${s ? `$${usd18(s.precio18)} (hace ${Math.round((ahora - s.fechaFuente) / 60)} min)` : 'sin vela en los últimos 5 min (normal con la bolsa cerrada si SODAX no cotiza 24/7)'}`);
    const cl = config[valor].chainlink;
    if (s && cl) {
      const l = await leerChainlink(pedir, RPC_ARBITRUM, cl.proxy, cl.decimales, ahora);
      if (l) console.log(`   Chainlink frente a SODAX: ${(Number(difBps(l.precio18, s.precio18)) / 100).toFixed(2)} %`);
    }
  } catch (e) {
    console.log(`   ✗ SODAX ${valor}: ${e instanceof Error ? e.message : e}`);
  }
  if (!config[valor].chainlink && !config[valor].sodax) {
    console.log(`   ✗ ${valor} se queda sin fuentes`);
    problemas++;
  }
}

// v0.4: EUR/USD para los mercados en EURC (el alimentador lo publica en el índice 1000 de la pizarra Chainlink).
const fx = {};
{
  console.log('\nEUR/USD (mercados en EURC, v0.4)');
  const c = lista.find((e) => e.proxyAddress && typeof e.name === 'string' && e.name.replace(/\s/g, '').toUpperCase() === 'EUR/USD' && !/stream/i.test(e.name) && !e.docs?.hidden);
  if (!c) {
    console.log('   ✗ no hay feed EUR/USD de Chainlink en Arbitrum');
    avisos++;
  } else {
    const proxy = c.proxyAddress.toLowerCase();
    try {
      const descripcion = texto(await rpc('eth_call', [{ to: proxy, data: '0x7284e416' }, 'latest']));
      const decimales = Number(BigInt(await rpc('eth_call', [{ to: proxy, data: '0x313ce567' }, 'latest'])));
      if (descripcion.replace(/\s/g, '').toUpperCase() !== 'EUR/USD') throw new Error(`description() = «${descripcion}»`);
      const l = await leerChainlink(pedir, RPC_ARBITRUM, proxy, decimales, ahora);
      fx['EUR/USD'] = { chainlink: { proxy, decimales, descripcion, desviacion: c.threshold !== undefined ? `${c.threshold} %` : undefined, latido: c.heartbeat !== undefined ? String(c.heartbeat) : undefined } };
      console.log(`   ✓ Chainlink ${proxy} · ${decimales} decimales · ${l ? `$${usd18(l.precio18)} (hace ${Math.round((ahora - l.fechaFuente) / 60)} min)` : 'sin ronda reciente'}`);
    } catch (e) {
      console.log(`   ✗ Chainlink ${proxy}: ${e instanceof Error ? e.message : e}`);
      avisos++;
    }
  }
}

writeFileSync(RUTA, `${JSON.stringify({ actualizado: new Date().toISOString(), rpc: RPC_ARBITRUM, fuentes: config, fx }, null, 2)}\n`);
console.log(`\nGuardado en deployments/alimentador-fuentes.json`);
if (problemas) {
  console.log(`${problemas} mercado(s) sin ninguna fuente: pega esta salida para revisarla.`);
  process.exit(1);
}
if (avisos) console.log(`${avisos} aviso(s): pega esta salida para revisarla.`);
console.log('Siguiente: node scripts/alimentador.mjs --simular');
