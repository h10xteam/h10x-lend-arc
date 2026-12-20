/**
 * Agente protector de H10X Lend en Arc testnet (v0.4). Vigila las posiciones protegidas en EscudoH10X y, cuando el
 * factor de salud de una baja de su umbral, llama a proteger(usuario, mercado): el contrato devuelve deuda con el
 * presupuesto del propio usuario hasta su objetivo y paga al agente una comisión del 0,2 % que cubre el gas.
 *
 * Firma con una wallet de Circle (Circle Wallets, controlada por el desarrollador) si .env.agente tiene CIRCLE_API_KEY,
 * CIRCLE_ENTITY_SECRET y CIRCLE_WALLET_ID (node scripts/agente-circle.mjs); si no, con una clave local (ARC_CLAVE).
 *
 *   node scripts/agente-protector.mjs              → el bucle (lo lanza harc-agente.service)
 *   node scripts/agente-protector.mjs --simular    → una vuelta que dice qué haría, sin enviar nada
 */
import { existsSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import {
  EVENTO_DEPOSITADO,
  REGLA_AGENTE,
  decodificarEstado,
  deRegistro,
  fmt6,
  fmtFactor,
  leerRegistros,
  llamadaEstado,
  llamadaProteger,
  mercadosDe,
  motivoProteger,
} from './lib/agente.mjs';
import { clienteCircle } from './lib/circle.mjs';
import { ARC_TESTNET, RAIZ } from './lib/env.mjs';
import { clienteRpc, cuentaArc, motivoRevert, usdcNativo } from './lib/evm.mjs';
import { direccionDeClave } from './lib/direccion.mjs';

const RUTA_ENV = join(RAIZ, '.env.agente');
const RUTA_ESTADO = join(RAIZ, 'deployments', 'agente-estado.json');
const SIMULAR = process.argv.includes('--simular');
const log = (t) => console.log(`${new Date().toLocaleTimeString('es-ES', { timeZone: 'Europe/Madrid', hour12: false })} ${t}`);
const enlace = (h) => `${ARC_TESTNET.explorador}/tx/${h}`;

export function leerEnvAgente(ruta = RUTA_ENV) {
  if (!existsSync(ruta)) throw new Error('No hay .env.agente: node scripts/agente-circle.mjs (o crea una cuenta local)');
  const modo = statSync(ruta).mode & 0o777;
  if (modo & 0o077) throw new Error(`.env.agente tiene permisos ${modo.toString(8)}: tienen que ser 600`);
  const v = {};
  for (const l of readFileSync(ruta, 'utf8').split('\n')) {
    const m = l.match(/^([A-Z0-9_]+)=(.*)$/);
    if (m) v[m[1]] = m[2].trim();
  }
  if (v.ARC_RED !== 'testnet') throw new Error('.env.agente no es de Arc testnet (ARC_RED=testnet)');
  return v;
}

/** Quién firma: la wallet de Circle o una clave local. */
function firmante(vars, arc) {
  if (vars.CIRCLE_API_KEY && vars.CIRCLE_ENTITY_SECRET && vars.CIRCLE_WALLET_ID) {
    if (!/^0x[0-9a-fA-F]{40}$/.test(vars.CIRCLE_WALLET_ADDRESS ?? '')) throw new Error('.env.agente: falta CIRCLE_WALLET_ADDRESS');
    const circle = clienteCircle({ apiKey: vars.CIRCLE_API_KEY, secreto: vars.CIRCLE_ENTITY_SECRET });
    return {
      tipo: `wallet de Circle ${vars.CIRCLE_WALLET_ID}`,
      direccion: vars.CIRCLE_WALLET_ADDRESS.toLowerCase(),
      async enviar(to, data, ref) {
        const id = await circle.ejecutar({ walletId: vars.CIRCLE_WALLET_ID, contrato: to, datos: data, refId: ref });
        const r = await circle.esperar(id);
        if (!r.ok) throw new Error(`Circle ${r.estado}${r.motivo ? `: ${r.motivo}` : ''}${r.hash ? ` (${enlace(r.hash)})` : ''}`);
        return r.hash;
      },
    };
  }
  if (vars.ARC_CLAVE && /^0x[0-9a-fA-F]{40}$/.test(vars.ARC_CUENTA ?? '')) {
    if (direccionDeClave(vars.ARC_CLAVE) !== vars.ARC_CUENTA.toLowerCase()) throw new Error('.env.agente: la clave no corresponde a ARC_CUENTA');
    const cuenta = cuentaArc({ rpc: arc, chainId: ARC_TESTNET.chainId, claveHex: vars.ARC_CLAVE });
    return {
      tipo: 'clave local',
      direccion: cuenta.direccion,
      async enviar(to, data) {
        const r = await cuenta.enviar({ to, data });
        if (!r.ok) throw new Error(`la transacción se minó pero falló (${enlace(r.hash)})`);
        return r.hash;
      },
    };
  }
  throw new Error('.env.agente sin firmante: configura la wallet de Circle (node scripts/agente-circle.mjs) o ARC_CLAVE/ARC_CUENTA');
}

async function main() {
  const vars = leerEnvAgente();
  const arc = clienteRpc(vars.ARC_RPC || ARC_TESTNET.rpc);
  if (Number(await arc('eth_chainId')) !== ARC_TESTNET.chainId) throw new Error('El RPC no es Arc testnet');
  const d = JSON.parse(readFileSync(join(RAIZ, 'deployments', 'arc-testnet.json'), 'utf8'));
  const rutaV04 = join(RAIZ, 'deployments', 'arc-testnet-v04.json');
  if (!existsSync(rutaV04)) throw new Error('No hay deployments/arc-testnet-v04.json: despliega antes la v0.4 (scripts/desplegar-v04.sh)');
  const v04 = JSON.parse(readFileSync(rutaV04, 'utf8'));
  const escudo = v04.escudo.toLowerCase();
  const mercados = mercadosDe(d, v04);
  const yo = firmante(vars, arc);
  log(`Agente protector · ${yo.tipo} · ${yo.direccion} · EscudoH10X ${escudo} · ${mercados.size} mercados · ${SIMULAR ? 'SIMULACIÓN' : 'en bucle'}`);

  const guardado = existsSync(RUTA_ESTADO) ? JSON.parse(readFileSync(RUTA_ESTADO, 'utf8')) : null;
  let desde = guardado?.escudo === escudo ? guardado.siguienteBloque : Number(v04.bloque ?? 0) || Math.max(0, Number(await arc('eth_blockNumber')) - 500_000);
  const posiciones = new Map((guardado?.escudo === escudo ? guardado.posiciones : []).map((p) => [`${p.usuario}:${p.id}`, p]));
  const intentos = new Map();
  const avisos = new Map();
  const avisar = (k, t) => {
    const ahora = Date.now();
    const p = avisos.get(k);
    if (p && p.t === t && ahora - p.f < 600_000) return;
    avisos.set(k, { t, f: ahora });
    log(t);
  };
  let ultimoSaldo = 0;

  async function vuelta() {
    const ahoraS = Math.floor(Date.now() / 1000);
    // 1. Posiciones nuevas (registros Depositado del escudo).
    const hasta = Number(await arc('eth_blockNumber'));
    if (hasta >= desde) {
      const logs = await leerRegistros(arc, { address: escudo, topics: [EVENTO_DEPOSITADO] }, desde, hasta);
      for (const l of logs) {
        const p = deRegistro(l);
        if (!p || !mercados.has(p.id)) continue;
        const k = `${p.usuario}:${p.id}`;
        if (!posiciones.has(k)) {
          posiciones.set(k, p);
          log(`Nueva posición protegida: ${p.usuario} en ${mercados.get(p.id).clave}`);
        }
      }
      desde = hasta + 1;
      if (!SIMULAR) writeFileSync(RUTA_ESTADO, `${JSON.stringify({ escudo, siguienteBloque: desde, posiciones: [...posiciones.values()] }, null, 2)}\n`);
    }

    // 2. Saldo de gas del agente.
    if (ahoraS - ultimoSaldo >= 600) {
      ultimoSaldo = ahoraS;
      const saldo = BigInt(await arc('eth_getBalance', [yo.direccion, 'latest']));
      if (SIMULAR || saldo < BigInt(Math.round(REGLA_AGENTE.usdcAviso * 1e6)) * 10n ** 12n) {
        log(`${SIMULAR ? 'Saldo del agente' : 'AVISO: al agente le quedan'} ${usdcNativo(saldo)} USDC para gas (${ARC_TESTNET.grifo} → ${yo.direccion})`);
      }
    }

    // 3. Estado de cada posición (lecturas gratis, todas a la vez).
    const lista = [...posiciones.values()];
    const estados = await Promise.all(
      lista.map((p) =>
        arc('eth_call', [{ to: escudo, data: llamadaEstado(p.usuario, mercados.get(p.id)) }, 'latest'])
          .then(decodificarEstado)
          .catch((e) => (avisar(`estado:${p.usuario}:${p.id}`, `estado(${p.usuario}, ${mercados.get(p.id).clave}): ${e.message}`), null)),
      ),
    );
    if (SIMULAR) log(`${lista.length} posiciones protegidas`);

    // 4. Proteger las que lo necesitan: primero en seco, luego de verdad.
    for (const [k, p] of lista.entries()) {
      const e = estados[k];
      if (!e) continue;
      const m = mercados.get(p.id);
      const clave = `${p.usuario}:${p.id}`;
      if (SIMULAR) log(`  ${p.usuario} · ${m.clave} · deuda ${fmt6(e.deuda)} ${m.simbolo} · factor ${e.conPrecio ? fmtFactor(e.factor) : 'sin precio'} · umbral ${fmtFactor(e.umbral)} → objetivo ${fmtFactor(e.objetivo)} · presupuesto ${fmt6(e.presupuesto)} ${m.simbolo}`);
      const motivo = motivoProteger(e, { ahoraS, ultimoIntentoS: intentos.get(clave) ?? 0 });
      if (!motivo) continue;
      const datos = llamadaProteger(p.usuario, m);
      try {
        await arc('eth_call', [{ from: yo.direccion, to: escudo, data: datos }, 'latest']);
      } catch (err) {
        avisar(`seco:${clave}`, `${m.clave} ${p.usuario}: ${motivo}, pero proteger() fallaría: ${motivoRevert(err.datos) ?? err.message}`);
        continue;
      }
      if (SIMULAR) {
        log(`  → protegería: ${motivo}`);
        continue;
      }
      intentos.set(clave, ahoraS);
      try {
        const hash = await yo.enviar(escudo, datos, `h10x-escudo-${m.clave}`);
        log(`✓ Protegido ${p.usuario} en ${m.clave} (${motivo}) · ${enlace(hash)}`);
      } catch (err) {
        avisar(`enviar:${clave}`, `✗ ${m.clave} ${p.usuario}: ${err.message}`);
      }
    }
  }

  let parar = false;
  for (const s of ['SIGTERM', 'SIGINT']) process.on(s, () => ((parar = true), log('Parando…')));
  while (!parar) {
    const t0 = Date.now();
    try {
      await vuelta();
    } catch (e) {
      avisar('vuelta', `Error en la vuelta: ${e instanceof Error ? e.message : e}`);
    }
    if (SIMULAR) break;
    const espera = REGLA_AGENTE.cadaMs - (Date.now() - t0);
    for (let t = 0; t < espera && !parar; t += 1000) await new Promise((r) => setTimeout(r, Math.min(1000, espera - t)));
  }
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main().catch((e) => {
    console.error(`✗ ${e instanceof Error ? e.message : String(e)}`);
    process.exit(1);
  });
}
