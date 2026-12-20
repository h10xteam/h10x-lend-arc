/**
 * H10X Lend en Arc · cuenta con passkey (v0.4). Circle Modular Wallets: una cuenta inteligente (Circle Smart Account)
 * cuyo dueño es una passkey del dispositivo (Face ID, Touch ID, huella o el gestor de contraseñas). Sin extensión, sin
 * MetaMask, sin frase semilla y con el gas patrocinado por el paymaster de Circle.
 *
 * Expone un proveedor al estilo EIP-1193 para la web (los mismos métodos que usa con MetaMask o WalletConnect):
 * eth_requestAccounts, eth_accounts, eth_chainId, eth_sendTransaction (una user operation), wallet_switchEthereumChain,
 * wallet_revokePermissions, y además enviarLote(llamadas): varias llamadas en una sola user operation (una sola
 * confirmación con Face ID para aprobar y depositar).
 *
 * La passkey se queda en el dispositivo; aquí solo se guarda (localStorage) su id y su clave pública, que no son
 * secretos, para volver a entrar sin pedir nada hasta la siguiente firma.
 */
import {
  WebAuthnMode,
  toCircleSmartAccount,
  toModularTransport,
  toPasskeyTransport,
  toWebAuthnCredential,
} from '@circle-fin/modular-wallets-core';
import { createPublicClient } from 'viem';
import { createBundlerClient, toWebAuthnAccount } from 'viem/account-abstraction';
import { arcTestnet } from 'viem/chains';

const CLAVE = 'h10x.arc.passkey';

function leerGuardada() {
  try {
    const c = JSON.parse(localStorage.getItem(CLAVE) || 'null');
    return c && typeof c.id === 'string' && /^0x[0-9a-fA-F]+$/.test(c.publicKey) ? c : null;
  } catch {
    return null;
  }
}

function guardar(c) {
  try {
    if (c) localStorage.setItem(CLAVE, JSON.stringify({ id: c.id, publicKey: c.publicKey }));
    else localStorage.removeItem(CLAVE);
  } catch {
    /* sin almacenamiento: habrá que volver a entrar */
  }
}

/**
 * crear({ clientKey, clientUrl, chainId, nombreUsuario, modo }) → proveedor.
 * modo: 'nueva' (registrar una passkey nueva; nombreUsuario() da el nombre) o 'entrar' (usar una que ya existe).
 */
export async function crear({ clientKey, clientUrl, chainId, nombreUsuario, modo = 'entrar' }) {
  if (chainId !== arcTestnet.id) throw new Error(`passkey: solo Arc testnet (${arcTestnet.id})`);
  const transportePasskey = toPasskeyTransport(clientUrl, clientKey);
  const transporte = toModularTransport(`${clientUrl}/arcTestnet`, clientKey);
  const cliente = createPublicClient({ chain: arcTestnet, transport: transporte });
  const bundler = createBundlerClient({ chain: arcTestnet, transport: transporte });
  const oyentes = new Map();
  let cuenta = null;

  async function abrir(credencial) {
    cuenta = await toCircleSmartAccount({ client: cliente, owner: toWebAuthnAccount({ credential: credencial }) });
    guardar(credencial);
    return cuenta;
  }

  async function entrar() {
    if (cuenta) return cuenta;
    const guardada = leerGuardada();
    if (guardada && modo === 'entrar') return abrir(guardada);
    let credencial;
    if (modo === 'nueva') {
      const nombre = await nombreUsuario();
      if (!nombre) throw Object.assign(new Error('rechazada'), { code: 4001 });
      credencial = await toWebAuthnCredential({ transport: transportePasskey, mode: WebAuthnMode.Register, username: nombre });
    } else {
      credencial = await toWebAuthnCredential({ transport: transportePasskey, mode: WebAuthnMode.Login });
    }
    return abrir(credencial);
  }

  async function enviar(llamadas) {
    const c = await entrar();
    const hashOp = await bundler.sendUserOperation({
      account: c,
      calls: llamadas.map((l) => ({ to: l.to, data: l.data, value: BigInt(l.value || 0) })),
      paymaster: true,
    });
    const r = await bundler.waitForUserOperationReceipt({ hash: hashOp, timeout: 120_000 });
    if (!r.success) throw new Error(`la operación se incluyó pero falló (${r.receipt.transactionHash})`);
    return r.receipt.transactionHash;
  }

  const emitir = (evento, dato) => (oyentes.get(evento) || []).forEach((f) => f(dato));

  return {
    esPasskey: true,
    nombreWallet: () => 'Passkey',
    async request({ method, params }) {
      switch (method) {
        case 'eth_requestAccounts': {
          const c = await entrar();
          return [c.address];
        }
        case 'eth_accounts': {
          if (cuenta) return [cuenta.address];
          const g = leerGuardada();
          if (!g) return [];
          return [(await abrir(g)).address];
        }
        case 'eth_chainId':
          return `0x${arcTestnet.id.toString(16)}`;
        case 'wallet_switchEthereumChain':
        case 'wallet_addEthereumChain': {
          const id = Number(params?.[0]?.chainId);
          if (id !== arcTestnet.id) throw Object.assign(new Error('La cuenta con passkey solo funciona en Arc testnet'), { code: 4902 });
          return null;
        }
        case 'eth_sendTransaction':
          return enviar([params[0]]);
        case 'wallet_revokePermissions':
          cuenta = null;
          guardar(null);
          emitir('accountsChanged', []);
          return null;
        default:
          throw Object.assign(new Error(`passkey: método no disponible (${method})`), { code: 4200 });
      }
    },
    enviarLote: enviar,
    on(evento, f) {
      oyentes.set(evento, [...(oyentes.get(evento) || []), f]);
    },
    removeListener(evento, f) {
      oyentes.set(evento, (oyentes.get(evento) || []).filter((g) => g !== f));
    },
  };
}

export const hayGuardada = () => leerGuardada() !== null;
