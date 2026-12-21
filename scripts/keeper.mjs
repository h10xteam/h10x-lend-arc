/**
 * Keeper de liquidaciones de H10X Lend en Arc testnet (v0.6): el liquidador de referencia, de código abierto, que
 * participa en las subastas holandesas de la plataforma (reglas en scripts/lib/keeper.mjs).
 *
 * Firma con una wallet de Circle (Circle Wallets, controlada por el desarrollador) si .env.agente tiene CIRCLE_API_KEY,
 * CIRCLE_ENTITY_SECRET, KEEPER_WALLET_ID y KEEPER_WALLET_ADDRESS (node scripts/agente-circle.mjs keeper); si no, con
 * una clave local (KEEPER_CLAVE y KEEPER_CUENTA en .env.agente). La wallet necesita USDC (y EURC para los mercados en
 * euros): con él devuelve la deuda que liquida y recibe la garantía con su bonificación.
 *
 *   node scripts/keeper.mjs              → el bucle (lo lanza harc-keeper.service)
 *   node scripts/keeper.mjs --simular    → una vuelta que dice qué haría con cada posición, sin enviar nada
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { leerEnvAgente } from './agente-protector.mjs';
import { clienteCircle } from './lib/circle.mjs';
import { direccionDeClave } from './lib/direccion.mjs';
import { ARC_TESTNET, RAIZ } from './lib/env.mjs';
import { clienteRpc, cuentaArc, motivoRevert, usdcNativo } from './lib/evm.mjs';
import {
  EVENTO_BORROW,
  MAX,
  REGLA_KEEPER,
  aDevolver,
  deBorrow,
  decidir,
  leerBonusPre,
  leerBonusSubasta,
  leerConsulta,
  leerMercado,
  leerParamsPre,
  leerPosicion,
  bloqueDePlataforma,
  leerRegistros,
  lifDe,
  llamar,
  mercadosKeeper,
  palabras,
  pct,
} from './lib/keeper.mjs';

const RUTA_ESTADO = join(RAIZ, 'deployments', 'keeper-estado.json');
const SIMULAR = process.argv.includes('--simular');
const log = (t) => console.log(`${new Date().toLocaleTimeString('es-ES', { timeZone: 'Europe/Madrid', hour12: false })} ${t}`);
const enlace = (h) => `${ARC_TESTNET.explorador}/tx/${h}`;
const leerJson = (r) => (existsSync(r) ? JSON.parse(readFileSync(r, 'utf8')) : null);
const fmt6 = (v) => (Number(v) / 1e6).toFixed(4);

/** Quién firma: la wallet de Circle del keeper o una clave local. */
function firmante(vars, arc) {
  if (vars.CIRCLE_API_KEY && vars.CIRCLE_ENTITY_SECRET && vars.KEEPER_WALLET_ID) {
    if (!/^0x[0-9a-fA-F]{40}$/.test(vars.KEEPER_WALLET_ADDRESS ?? '')) throw new Error('.env.agente: falta KEEPER_WALLET_ADDRESS');
    const circle = clienteCircle({ apiKey: vars.CIRCLE_API_KEY, secreto: vars.CIRCLE_ENTITY_SECRET });
    return {
      tipo: `wallet de Circle ${vars.KEEPER_WALLET_ID}`,
      direccion: vars.KEEPER_WALLET_ADDRESS.toLowerCase(),
      async enviar(to, data, ref) {
        const id = await circle.ejecutar({ walletId: vars.KEEPER_WALLET_ID, contrato: to, datos: data, refId: ref });
        const r = await circle.esperar(id);
        if (!r.ok) throw new Error(`Circle ${r.estado}${r.motivo ? `: ${r.motivo}` : ''}${r.hash ? ` (${enlace(r.hash)})` : ''}`);
        return r.hash;
      },
    };
  }
  if (vars.KEEPER_CLAVE && /^0x[0-9a-fA-F]{40}$/.test(vars.KEEPER_CUENTA ?? '')) {
    if (direccionDeClave(vars.KEEPER_CLAVE) !== vars.KEEPER_CUENTA.toLowerCase()) throw new Error('.env.agente: KEEPER_CLAVE no es la de KEEPER_CUENTA');
    const cuenta = cuentaArc({ rpc: arc, chainId: ARC_TESTNET.chainId, claveHex: vars.KEEPER_CLAVE });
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
  throw new Error('.env.agente sin firmante del keeper: node scripts/agente-circle.mjs keeper (o KEEPER_CLAVE/KEEPER_CUENTA)');
}

async function main() {
  const vars = leerEnvAgente();
  // KEEPER_RPC (opcional, en .env.agente): otro RPC de Arc testnet para el keeper, p. ej. el de dRPC o Blockdaemon.
  const arc = clienteRpc(vars.KEEPER_RPC || vars.ARC_RPC || ARC_TESTNET.rpc);
  if (Number(await arc('eth_chainId')) !== ARC_TESTNET.chainId) throw new Error('El RPC no es Arc testnet');
  const d = leerJson(join(RAIZ, 'deployments', 'arc-testnet.json'));
  if (!d) throw new Error('No hay deployments/arc-testnet.json');
  const v04 = leerJson(join(RAIZ, 'deployments', 'arc-testnet-v04.json'));
  const demo = leerJson(join(RAIZ, 'deployments', 'arc-testnet-demo.json'));
  const morpho = d.morpho.toLowerCase();
  const liquidador = d.liquidador.toLowerCase();
  const mercados = mercadosKeeper(d, v04, demo);
  const yo = firmante(vars, arc);
  log(`Keeper de liquidaciones · ${yo.tipo} · ${yo.direccion} · ${mercados.size} mercados${demo ? ' (con la demo)' : ''} · ${SIMULAR ? 'SIMULACIÓN' : 'en bucle'}`);

  // Parámetros de cada pre-liquidación (fijos: se leen una vez).
  const paramsPre = new Map();
  for (const m of mercados.values()) {
    if (m.preliq) paramsPre.set(m.preliq, leerParamsPre(await arc('eth_call', [{ to: m.preliq, data: llamar.preParams() }, 'latest'])));
  }

  const guardado = leerJson(RUTA_ESTADO);
  const mismo = guardado?.morpho === morpho && guardado?.direccion === yo.direccion;
  const actual = Number(await arc('eth_blockNumber'));
  // Desde el despliegue de la plataforma (Morpho es propio: antes no hay préstamos). Sin el envío, 2 M de bloques antes.
  const plataforma = bloqueDePlataforma(leerJson(join(RAIZ, 'broadcast', 'PlataformaArc.s.sol', String(ARC_TESTNET.chainId), 'run-latest.json')));
  const inicio =
    Number(vars.KEEPER_DESDE_BLOQUE) || plataforma || Math.max(0, Math.min(...[v04?.bloque, demo?.bloque].filter(Boolean).map(Number), actual) - 2_000_000);
  let desde = mismo ? guardado.siguienteBloque : inicio;
  const posiciones = new Map((mismo ? guardado.posiciones : []).map((p) => [`${p.id}:${p.prestatario}`, p]));
  const hechas = mismo ? guardado.hechas ?? [] : [];
  const intentos = new Map();
  const avisos = new Map();
  const avisar = (k, t) => {
    const ahora = Date.now();
    const p = avisos.get(k);
    if (p && p.t === t && ahora - p.f < 600_000) return;
    avisos.set(k, { t, f: ahora });
    log(t);
  };
  const guardar = () => {
    // También en la simulación: lo leído (prestatarios y hasta qué bloque) vale igual para el servicio.
    writeFileSync(RUTA_ESTADO, `${JSON.stringify({ morpho, direccion: yo.direccion, siguienteBloque: desde, posiciones: [...posiciones.values()], hechas: hechas.slice(-50) }, null, 2)}\n`);
  };
  let ultimoSaldo = 0;

  /** La autorización del token del préstamo para el contrato que cobra; si falta, la da (una vez, al máximo). */
  async function autorizar(token, gastador, cantidad) {
    const hay = palabras(await arc('eth_call', [{ to: token, data: llamar.allowance(yo.direccion, gastador) }, 'latest']))[0];
    if (hay >= cantidad) return true;
    if (SIMULAR) return log(`  → autorizaría ${gastador} en ${token}`), true;
    const hash = await yo.enviar(token, llamar.approve(gastador, MAX), 'h10x-keeper-approve');
    log(`✓ Autorizado ${gastador} a cobrar en ${token} · ${enlace(hash)}`);
    return true;
  }

  async function vuelta() {
    const ahoraS = Math.floor(Date.now() / 1000);
    // 1. Prestatarios nuevos: registros Borrow de Morpho en los mercados de la plataforma.
    const hasta = Number(await arc('eth_blockNumber'));
    if (hasta >= desde) {
      const total = hasta - desde + 1;
      if (total > 50_000) log(`Busco prestatarios en ${total} bloques (desde el ${desde}): unas ${Math.ceil(total / REGLA_KEEPER.ventanaLogs)} consultas de registros`);
      const empiezo = desde;
      await leerRegistros(arc, { address: morpho, topics: [EVENTO_BORROW, [...mercados.keys()]] }, desde, hasta, {
        alTramo: (logs, hastaBloque) => {
          for (const l of logs) {
            const p = deBorrow(l);
            if (!p || !mercados.has(p.id)) continue;
            const k = `${p.id}:${p.prestatario}`;
            if (!posiciones.has(k)) {
              posiciones.set(k, p);
              log(`Vigilo ${p.prestatario} en ${mercados.get(p.id).clave}`);
            }
          }
          // Lo leído se guarda tramo a tramo: si el servicio se reinicia, sigue desde aquí.
          desde = hastaBloque + 1;
          if (total > 50_000) guardar();
        },
        progreso: (bloque, _, nota) => log(`  registros: ${Math.floor(((bloque - empiezo) * 100) / total)} % (${posiciones.size} posiciones)${nota ? ` · ${nota}` : ''}`),
      });
      desde = hasta + 1;
      guardar();
    }

    // 2. Saldo del keeper (gas y lo que devuelve).
    if (ahoraS - ultimoSaldo >= 600 || SIMULAR) {
      ultimoSaldo = ahoraS;
      const saldo = BigInt(await arc('eth_getBalance', [yo.direccion, 'latest']));
      if (SIMULAR || saldo < BigInt(REGLA_KEEPER.usdcAviso) * 10n ** 18n) log(`${SIMULAR ? 'Saldo del keeper' : 'AVISO: al keeper le quedan'} ${usdcNativo(saldo)} USDC (${ARC_TESTNET.grifo} → ${yo.direccion})`);
    }

    // 3. Estado de los mercados con posiciones vigiladas (una lectura por mercado).
    const porMercado = new Map();
    for (const p of posiciones.values()) porMercado.set(p.id, [...(porMercado.get(p.id) ?? []), p]);
    if (SIMULAR) log(`${posiciones.size} posiciones vigiladas en ${porMercado.size} mercados`);
    for (const [id, lista] of porMercado) {
      const m = mercados.get(id);
      let mercado;
      let consulta;
      let subasta = null;
      try {
        [mercado, consulta] = await Promise.all([
          arc('eth_call', [{ to: morpho, data: llamar.market(id) }, 'latest']).then(leerMercado),
          arc('eth_call', [{ to: m.mp.oraculo, data: llamar.consultar() }, 'latest']).then(leerConsulta),
        ]);
        subasta = await arc('eth_call', [{ to: liquidador, data: llamar.bonusSubasta(m.mp) }, 'latest']).then(leerBonusSubasta).catch(() => null);
      } catch (err) {
        avisar(`mercado:${id}`, `${m.clave}: no se pudo leer el mercado (${err.message})`);
        continue;
      }
      for (const p of lista) {
        const k = `${p.id}:${p.prestatario}`;
        let accion;
        let pos;
        try {
          pos = leerPosicion(await arc('eth_call', [{ to: morpho, data: llamar.position(id, p.prestatario) }, 'latest']));
          let pre = null;
          if (m.preliq) {
            const [aut, bonus] = await Promise.all([
              arc('eth_call', [{ to: morpho, data: llamar.isAuthorized(p.prestatario, m.preliq) }, 'latest']).then((h) => palabras(h)[0] === 1n),
              arc('eth_call', [{ to: m.preliq, data: llamar.bonusPre(p.prestatario) }, 'latest']).then(leerBonusPre),
            ]);
            pre = { params: paramsPre.get(m.preliq), autorizado: aut, bonus };
          }
          accion = decidir({ mercado, pos, precio: consulta.precio, lectura: consulta.lectura, decGarantia: m.decGarantia, decPrestamo: m.decPrestamo, lltv: m.mp.lltv, pre, subasta, ahoraS });
        } catch (err) {
          avisar(`pos:${k}`, `${m.clave} ${p.prestatario}: ${err.message}`);
          continue;
        }
        if (accion.tipo === 'quitar') {
          posiciones.delete(k);
          continue;
        }
        if (SIMULAR) log(`  ${m.clave} · ${p.prestatario} · deuda ${fmt6(accion.deuda ?? 0n)} ${m.simbolo} · LTV ${accion.ltv === undefined || accion.ltv === MAX ? '—' : pct(accion.ltv)} · ${accion.motivo}`);
        if (accion.tipo === 'nada') continue;
        if (ahoraS - (intentos.get(k) ?? 0) < REGLA_KEEPER.esperaTrasIntentoS) continue;

        // La llamada y a quién hay que autorizar el préstamo que se devuelve.
        let to;
        let datos;
        let gastador = null;
        if (accion.tipo === 'abrir') [to, datos] = [m.preliq, llamar.abrir(p.prestatario)];
        else if (accion.tipo === 'cerrar') [to, datos] = [m.preliq, llamar.cerrar(p.prestatario)];
        else if (accion.tipo === 'preliquidar') [to, datos, gastador] = [m.preliq, llamar.preLiquidate(p.prestatario, accion.incautar, accion.partes), m.preliq];
        else if (accion.tipo === 'subasta') [to, datos, gastador] = [liquidador, llamar.liquidar(m.mp, p.prestatario, accion.incautar, accion.partes, yo.direccion), liquidador];
        else [to, datos, gastador] = [morpho, llamar.liquidate(m.mp, p.prestatario, accion.incautar, accion.partes), morpho];

        intentos.set(k, ahoraS);
        try {
          if (gastador) {
            // Por participaciones, la deuda que se devuelve; por garantía, lo que vale dividido por la LIF de Morpho.
            const necesita = (aDevolver(accion, mercado, pos, consulta.precio, m.decGarantia, m.decPrestamo, lifDe(m.mp.lltv)) * 101n) / 100n + 1n;
            const saldo = palabras(await arc('eth_call', [{ to: m.mp.prestamo, data: llamar.balanceOf(yo.direccion) }, 'latest']))[0];
            if (saldo < necesita) {
              avisar(`saldo:${k}`, `✗ ${m.clave} ${p.prestatario}: ${accion.motivo}, pero al keeper le faltan ${m.simbolo} (tiene ${fmt6(saldo)}, necesita ${fmt6(necesita)})`);
              continue;
            }
            await autorizar(m.mp.prestamo, gastador, necesita);
          }
          // En seco antes de enviar (con la autorización ya dada, si hacía falta).
          try {
            await arc('eth_call', [{ from: yo.direccion, to, data: datos }, 'latest']);
          } catch (err) {
            avisar(`seco:${k}:${accion.tipo}`, `${m.clave} ${p.prestatario}: ${accion.motivo}, pero fallaría: ${motivoRevert(err.datos) ?? err.message}`);
            continue;
          }
          if (SIMULAR) {
            log(`  → ${accion.tipo}: ${accion.motivo}`);
            continue;
          }
          const hash = await yo.enviar(to, datos, `h10x-keeper-${accion.tipo}`);
          log(`✓ ${m.clave} ${p.prestatario}: ${accion.motivo} · ${enlace(hash)}`);
          hechas.push({ tipo: accion.tipo, mercado: m.clave, prestatario: p.prestatario, motivo: accion.motivo, hash, cuando: ahoraS });
          guardar();
        } catch (err) {
          avisar(`enviar:${k}`, `✗ ${m.clave} ${p.prestatario} (${accion.tipo}): ${err.message}`);
        }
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
    const espera = REGLA_KEEPER.cadaMs - (Date.now() - t0);
    for (let t = 0; t < espera && !parar; t += 1000) await new Promise((r) => setTimeout(r, Math.min(1000, espera - t)));
  }
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main().catch((e) => {
    console.error(`✗ ${e instanceof Error ? e.message : String(e)}`);
    process.exit(1);
  });
}
