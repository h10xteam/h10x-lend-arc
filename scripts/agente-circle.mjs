/**
 * Prepara la wallet de Circle del agente protector (Circle Wallets, controlada por el desarrollador, en Arc testnet).
 * Antes: la API key de testnet en .env.agente (CIRCLE_API_KEY=…, ver LEEME). Nada de esto imprime la API key ni el
 * entity secret.
 *
 *   node scripts/agente-circle.mjs secreto   → crea el entity secret (32 bytes) en .env.agente y lo registra en Circle;
 *                                               guarda el fichero de recuperación en circle-recuperacion.dat (600)
 *   node scripts/agente-circle.mjs wallet    → crea un conjunto y una wallet EOA en ARC-TESTNET y las apunta en .env.agente
 *   node scripts/agente-circle.mjs ver       → enseña la wallet y su USDC en Arc (para el gas)
 *   node scripts/agente-circle.mjs keeper    → v0.6: una segunda wallet en el mismo conjunto para el keeper de
 *                                               liquidaciones (KEEPER_WALLET_ID y KEEPER_WALLET_ADDRESS en .env.agente)
 */
import { randomBytes } from 'node:crypto';
import { appendFileSync, chmodSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { leerEnvAgente } from './agente-protector.mjs';
import { cifrarSecreto, clienteCircle } from './lib/circle.mjs';
import { ARC_TESTNET, RAIZ } from './lib/env.mjs';
import { clienteRpc, usdcNativo } from './lib/evm.mjs';

const RUTA_ENV = join(RAIZ, '.env.agente');
const orden = process.argv[2];

function apuntar(valores) {
  appendFileSync(RUTA_ENV, Object.entries(valores).map(([k, v]) => `${k}=${v}\n`).join(''));
  chmodSync(RUTA_ENV, 0o600);
}

const vars = leerEnvAgente(RUTA_ENV);
if (!vars.CIRCLE_API_KEY) {
  console.error('✗ Falta CIRCLE_API_KEY en .env.agente (la API key de testnet de console.circle.com). Mira el LEEME.');
  process.exit(1);
}
if (!/^TEST_API_KEY:/.test(vars.CIRCLE_API_KEY)) console.log('! La API key no empieza por TEST_API_KEY: ¿es de testnet?');

if (orden === 'secreto') {
  let secreto = vars.CIRCLE_ENTITY_SECRET;
  if (secreto) {
    console.log('Ya hay CIRCLE_ENTITY_SECRET en .env.agente: intento registrarlo (si ya lo estaba, Circle lo dirá).');
  } else {
    secreto = randomBytes(32).toString('hex');
    apuntar({ CIRCLE_ENTITY_SECRET: secreto });
    console.log('✓ Entity secret nuevo guardado en .env.agente (no se imprime).');
  }
  const circle = clienteCircle({ apiKey: vars.CIRCLE_API_KEY, secreto });
  try {
    const r = await circle.registrarSecreto();
    const recuperacion = r?.recoveryFile;
    if (recuperacion) {
      const ruta = join(RAIZ, 'circle-recuperacion.dat');
      writeFileSync(ruta, recuperacion, { mode: 0o600 });
      console.log(`✓ Registrado en Circle. Fichero de recuperación: ${ruta}`);
      console.log('  Cópialo a un sitio seguro fuera del VPS: sin él y sin el entity secret, la wallet no se recupera.');
    } else {
      console.log('✓ Registrado en Circle.');
    }
  } catch (e) {
    console.log(`✗ No se pudo registrar por la API: ${e.message}`);
    console.log('  Regístralo en la consola: console.circle.com → Wallets → Dev Controlled → Configurator → Entity Secret,');
    console.log('  pegando este texto cifrado (es de un solo uso y no revela el secreto):\n');
    console.log(cifrarSecreto(secreto, await circle.clavePublica()));
    console.log('\n  Descarga el fichero de recuperación que te da la consola y guárdalo fuera del VPS.');
  }
} else if (orden === 'wallet') {
  if (!vars.CIRCLE_ENTITY_SECRET) {
    console.error('✗ Antes: node scripts/agente-circle.mjs secreto');
    process.exit(1);
  }
  if (vars.CIRCLE_WALLET_ID) {
    console.log(`Ya hay wallet: ${vars.CIRCLE_WALLET_ID} (${vars.CIRCLE_WALLET_ADDRESS}). No creo otra.`);
    process.exit(0);
  }
  const circle = clienteCircle({ apiKey: vars.CIRCLE_API_KEY, secreto: vars.CIRCLE_ENTITY_SECRET });
  const conjunto = vars.CIRCLE_WALLET_SET_ID || (await circle.crearConjunto('H10X Lend · agente protector')).id;
  if (!vars.CIRCLE_WALLET_SET_ID) apuntar({ CIRCLE_WALLET_SET_ID: conjunto });
  const w = await circle.crearWallet(conjunto);
  apuntar({ CIRCLE_WALLET_ID: w.id, CIRCLE_WALLET_ADDRESS: w.address });
  console.log(`✓ Wallet de Circle ${w.id} en ${w.blockchain}: ${w.address}`);
  console.log(`  Ponle 2 USDC para el gas: ${ARC_TESTNET.grifo} (Arc Testnet) → ${w.address}`);
  console.log('  Después: node scripts/agente-protector.mjs --simular');
} else if (orden === 'ver') {
  if (!vars.CIRCLE_WALLET_ID) {
    console.error('✗ No hay wallet: node scripts/agente-circle.mjs wallet');
    process.exit(1);
  }
  const circle = clienteCircle({ apiKey: vars.CIRCLE_API_KEY, secreto: vars.CIRCLE_ENTITY_SECRET });
  const w = await circle.wallet(vars.CIRCLE_WALLET_ID);
  const saldo = BigInt(await clienteRpc(vars.ARC_RPC || ARC_TESTNET.rpc)('eth_getBalance', [w.address, 'latest']));
  console.log(`Wallet de Circle ${w.id} · ${w.blockchain} · ${w.state} · ${w.address} · ${usdcNativo(saldo)} USDC`);
} else if (orden === 'keeper') {
  if (!vars.CIRCLE_ENTITY_SECRET || !vars.CIRCLE_WALLET_SET_ID) {
    console.error('✗ Antes: node scripts/agente-circle.mjs secreto y wallet (el conjunto del agente)');
    process.exit(1);
  }
  const circle = clienteCircle({ apiKey: vars.CIRCLE_API_KEY, secreto: vars.CIRCLE_ENTITY_SECRET });
  if (vars.KEEPER_WALLET_ID) {
    const w = await circle.wallet(vars.KEEPER_WALLET_ID);
    const saldo = BigInt(await clienteRpc(vars.ARC_RPC || ARC_TESTNET.rpc)('eth_getBalance', [w.address, 'latest']));
    console.log(`Wallet del keeper ${w.id} · ${w.blockchain} · ${w.state} · ${w.address} · ${usdcNativo(saldo)} USDC`);
    process.exit(0);
  }
  const w = await circle.crearWallet(vars.CIRCLE_WALLET_SET_ID);
  apuntar({ KEEPER_WALLET_ID: w.id, KEEPER_WALLET_ADDRESS: w.address });
  console.log(`✓ Wallet de Circle del keeper ${w.id} en ${w.blockchain}: ${w.address}`);
  console.log(`  Ponle 20 USDC (gas y deuda que devuelve al liquidar): ${ARC_TESTNET.grifo} (Arc Testnet) → ${w.address}`);
  console.log('  Después: node scripts/keeper.mjs --simular');
} else {
  console.log('Uso: node scripts/agente-circle.mjs secreto | wallet | ver | keeper');
  process.exit(1);
}
