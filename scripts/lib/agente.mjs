/**
 * Reglas y codificación del agente protector (v0.4), sin red: las prueba scripts/pruebas-agente.mjs.
 *
 * El agente vigila las posiciones con protección en EscudoH10X y, cuando una baja de su umbral, llama a
 * proteger(usuario, mercado). El contrato decide cuánto devolver y paga la comisión: el agente no puede hacer otra cosa
 * que devolver deuda del propio usuario con el presupuesto que el usuario dejó para eso.
 */
import { keccak256 } from './direccion.mjs';
import { selector } from './evm.mjs';

const TUPLA = '(address,address,address,address,uint256)';
export const FIRMA_ESTADO = `estado(address,${TUPLA})`;
export const FIRMA_PROTEGER = `proteger(address,${TUPLA})`;
export const EVENTO_DEPOSITADO = '0x' + keccak256(Buffer.from('Depositado(address,bytes32,uint256,uint256)')).toString('hex');
export const EVENTO_PROTEGIDO = '0x' + keccak256(Buffer.from('Protegido(address,bytes32,address,uint256,uint256,uint256,uint256)')).toString('hex');
export const MAX = (1n << 256n) - 1n;
export const REGLA_AGENTE = {
  cadaMs: 15_000,
  /** Tras proteger una posición, no se vuelve a intentar en ese tiempo (la siguiente vuelta ya la ve sana). */
  esperaTrasProtegerS: 60,
  /** Aviso si a la wallet del agente le queda menos USDC (gas) que esto. */
  usdcAviso: 0.5,
  /** Ventana inicial de eth_getLogs (se parte en dos si el RPC la rechaza). */
  ventanaLogs: 50_000,
};

const palabra = (v) => BigInt(v).toString(16).padStart(64, '0');
const direccion = (hex) => {
  if (!/^0x[0-9a-fA-F]{40}$/.test(hex)) throw new Error(`dirección inválida: ${hex}`);
  return hex.slice(2).toLowerCase().padStart(64, '0');
};

/** Los mercados (USDC y EURC) que conoce el agente, por id: lo necesario para el MarketParams. */
export function mercadosDe(d, v04) {
  const out = new Map();
  for (const m of d.mercados) {
    out.set(m.id.toLowerCase(), { clave: m.valor, prestamo: d.usdc, garantia: m.token, oraculo: m.oraculo, irm: d.irm, lltv: BigInt(m.lltv), simbolo: 'USDC', decimales: 6 });
  }
  for (const m of v04?.mercadosEurc ?? []) {
    out.set(m.id.toLowerCase(), { clave: `${m.valor}·EURC`, prestamo: v04.eurc, garantia: m.token, oraculo: m.oraculo, irm: d.irm, lltv: BigInt(m.lltv), simbolo: 'EURC', decimales: 6 });
  }
  return out;
}

const tupla = (mp) => direccion(mp.prestamo) + direccion(mp.garantia) + direccion(mp.oraculo) + direccion(mp.irm) + palabra(mp.lltv);
export const llamadaEstado = (usuario, mp) => '0x' + selector(FIRMA_ESTADO) + direccion(usuario) + tupla(mp);
export const llamadaProteger = (usuario, mp) => '0x' + selector(FIRMA_PROTEGER) + direccion(usuario) + tupla(mp);

/** id de Morpho de un MarketParams: keccak256(abi.encode(mp)). */
export const idDe = (mp) => '0x' + keccak256(Buffer.from(tupla(mp), 'hex')).toString('hex');

export function decodificarEstado(hex) {
  const h = hex.slice(2);
  if (h.length < 7 * 64) throw new Error('estado(): respuesta corta');
  const w = (i) => BigInt(`0x${h.slice(i * 64, (i + 1) * 64)}`);
  return { presupuesto: w(0), umbral: w(1), objetivo: w(2), deuda: w(3), factor: w(4), conPrecio: w(5) === 1n, activable: w(6) === 1n };
}

/** (usuario, id) de un registro Depositado. */
export function deRegistro(log) {
  if (log.topics?.[0]?.toLowerCase() !== EVENTO_DEPOSITADO) return null;
  return { usuario: '0x' + log.topics[1].slice(-40).toLowerCase(), id: log.topics[2].toLowerCase() };
}

/** Qué hacer con una posición en esta vuelta: null (nada) o el motivo para proteger. */
export function motivoProteger(e, { ahoraS, ultimoIntentoS = 0 }) {
  if (!e.conPrecio || !e.activable || e.presupuesto === 0n || e.deuda === 0n) return null;
  if (ahoraS - ultimoIntentoS < REGLA_AGENTE.esperaTrasProtegerS) return null;
  return `factor de salud ${fmtFactor(e.factor)} < umbral ${fmtFactor(e.umbral)}`;
}

export const fmtFactor = (wad) => (wad >= MAX / 2n ? '∞' : (Number(wad / 10n ** 14n) / 1e4).toFixed(4));
export const fmt6 = (v) => (Number(v) / 1e6).toFixed(2);

/** Lee registros en ventanas que se parten en dos si el RPC se queja (rango demasiado grande). */
export async function leerRegistros(rpc, filtro, desde, hasta, ventana = REGLA_AGENTE.ventanaLogs) {
  const out = [];
  let a = desde;
  let v = ventana;
  while (a <= hasta) {
    const b = Math.min(hasta, a + v - 1);
    try {
      const logs = await rpc('eth_getLogs', [{ ...filtro, fromBlock: '0x' + a.toString(16), toBlock: '0x' + b.toString(16) }]);
      out.push(...logs);
      a = b + 1;
    } catch (e) {
      if (v <= 500) throw e;
      v = Math.floor(v / 2);
    }
  }
  return out;
}
