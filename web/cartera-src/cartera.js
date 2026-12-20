// H10X Lend en Arc · módulo de WalletConnect de la web (testnet). Solo se descarga al elegir «WalletConnect»: sirve
// para conectar desde Safari o Chrome del móvil una wallet que está en otra app (MetaMask, Rabby, Trust, OKX…) sin
// salir del navegador. Devuelve un proveedor con la misma forma que el de una wallet de navegador (EIP-1193), así que
// la web lo usa igual. La wallet enseña, firma y envía cada transacción; este módulo nunca ve ni guarda claves.
import UniversalProvider from '@walletconnect/universal-provider';
import { WalletConnectModal } from '@walletconnect/modal';

/** MetaMask en el directorio de WalletConnect: sale la primera en la lista. */
const METAMASK = 'c57ca95b47569778a828d19178114f4db188b89b763c899ba0be274e97267d96';
const METODOS = ['eth_sendTransaction', 'personal_sign', 'wallet_switchEthereumChain', 'wallet_addEthereumChain'];

const error = (mensaje, code) => Object.assign(new Error(mensaje), { code });

/** Número de cadena en hexadecimal a partir de 'eip155:5042002', '5042002', 5042002 o '0x4cef52'. */
function hex(c) {
  if (c === null || c === undefined) return null;
  const s = String(c);
  if (/^0x[0-9a-f]+$/i.test(s)) return s.toLowerCase();
  const n = Number(s.split(':').pop());
  return Number.isFinite(n) ? `0x${n.toString(16)}` : null;
}

/**
 * Crea el proveedor. o: { projectId, chainId (número), rpc, nombre, descripcion, url, icono, otras }.
 * otras (v0.4): [{ chainId, rpc }] de las cadenas de CCTP, para traer USDC a Arc desde ellas (h10x_enviarEn).
 * Si había una sesión de antes (en el almacenamiento del navegador), la recupera.
 */
export async function crear(o) {
  const CADENA = `eip155:${o.chainId}`;
  const up = await UniversalProvider.init({
    projectId: o.projectId,
    logger: 'error',
    metadata: { name: o.nombre, description: o.descripcion, url: o.url, icons: [o.icono] },
  });
  const modal = new WalletConnectModal({
    projectId: o.projectId,
    chains: [CADENA],
    themeMode: 'dark',
    explorerRecommendedWalletIds: [METAMASK],
  });
  up.on('display_uri', (uri) => {
    modal.openModal({ uri });
  });

  const oyentes = { accountsChanged: new Set(), chainChanged: new Set(), disconnect: new Set() };
  const emitir = (ev, x) => {
    for (const f of oyentes[ev] || []) {
      try {
        f(x);
      } catch {
        /* un oyente que falla no para a los demás */
      }
    }
  };

  const ns = () => up.session?.namespaces?.eip155;
  const cadenasAprobadas = () => {
    const n = ns();
    if (!n) return [];
    return [...new Set([...(n.chains || []), ...(n.accounts || []).map((a) => a.split(':').slice(0, 2).join(':'))])];
  };
  const aprobada = () => cadenasAprobadas().includes(CADENA);
  let actual = null;
  const cadenaActual = () => actual || (aprobada() ? CADENA : cadenasAprobadas()[0] || CADENA);
  function cuentas() {
    const n = ns();
    if (!n) return [];
    const todas = (n.accounts || []).map((a) => a.split(':'));
    const propias = todas.filter((a) => `${a[0]}:${a[1]}` === CADENA);
    return [...new Set((propias.length ? propias : todas).map((a) => a[2].toLowerCase()))];
  }

  up.on('accountsChanged', (lista) => emitir('accountsChanged', (lista || []).map((a) => String(a).split(':').pop().toLowerCase())));
  up.on('chainChanged', (c) => {
    const h = hex(c);
    if (!h) return;
    actual = `eip155:${parseInt(h, 16)}`;
    emitir('chainChanged', h);
  });
  up.on('session_update', () => emitir('chainChanged', hex(cadenaActual())));
  up.on('session_delete', () => {
    actual = null;
    emitir('accountsChanged', []);
    emitir('disconnect', null);
  });

  async function conectar() {
    if (up.session) return cuentas();
    // Si el usuario cierra la ventana de WalletConnect sin conectar, se da por rechazado.
    let quitar = () => undefined;
    const cerrada = new Promise((_, rechazar) => {
      quitar = modal.subscribeModal((estado) => {
        if (!estado.open && !up.session) rechazar(error('User rejected the connection', 4001));
      });
    });
    try {
      await Promise.race([
        up.connect({
          optionalNamespaces: {
            eip155: {
              methods: METODOS,
              // Ethereum va de respaldo: si la wallet aún no conoce Arc testnet, la sesión se aprueba igual y la web le
              // pide añadirla y cambiar a ella (wallet_addEthereumChain y wallet_switchEthereumChain).
              chains: [CADENA, ...(o.otras || []).map((c) => `eip155:${c.chainId}`), 'eip155:1'],
              events: ['chainChanged', 'accountsChanged'],
              rpcMap: { [o.chainId]: o.rpc, ...Object.fromEntries((o.otras || []).map((c) => [c.chainId, c.rpc])) },
            },
          },
        }),
        cerrada,
      ]);
    } finally {
      quitar();
      modal.closeModal();
    }
    actual = aprobada() ? CADENA : null;
    return cuentas();
  }

  async function desconectar() {
    try {
      if (up.session) await up.disconnect();
    } catch {
      /* ya estaba desconectada */
    }
    actual = null;
  }

  return {
    esWalletConnect: true,
    /** Nombre de la wallet conectada (de su propia descripción). */
    nombreWallet: () => up.session?.peer?.metadata?.name || null,
    /** Enlace para abrir la app de la wallet y confirmar (en el móvil). */
    enlaceWallet: () => {
      const r = up.session?.peer?.metadata?.redirect;
      return r?.universal || r?.native || null;
    },
    async request({ method, params }) {
      switch (method) {
        case 'eth_requestAccounts':
          return conectar();
        case 'eth_accounts':
          return up.session ? cuentas() : [];
        case 'eth_chainId':
          return hex(cadenaActual());
        case 'wallet_revokePermissions':
          await desconectar();
          return null;
        case 'h10x_enviarEn': {
          // v0.4: una transacción en otra cadena de la sesión (el paso de origen de CCTP), sin cambiar la de Arc.
          if (!up.session) throw error('Wallet not connected', 4100);
          const { chainId, tx } = params[0];
          const cadena = `eip155:${Number(chainId)}`;
          if (!cadenasAprobadas().includes(cadena)) throw error(`This WalletConnect session does not include ${cadena}: disconnect and connect again`, 4901);
          return up.request({ method: 'eth_sendTransaction', params: [tx] }, cadena);
        }
        case 'wallet_switchEthereumChain':
        case 'wallet_addEthereumChain':
        case 'eth_sendTransaction':
        case 'personal_sign': {
          if (!up.session) throw error('Wallet not connected', 4100);
          if (method === 'eth_sendTransaction' && !aprobada()) throw error('Arc testnet is not approved in this wallet session: switch to it first', 4901);
          const cadena = method === 'eth_sendTransaction' ? CADENA : cadenaActual();
          const r = await up.request({ method, params }, cadena);
          if (method === 'wallet_switchEthereumChain' || method === 'wallet_addEthereumChain') {
            if (aprobada()) {
              actual = CADENA;
              up.setDefaultChain(CADENA, o.rpc);
            }
            emitir('chainChanged', hex(cadenaActual()));
          }
          return r;
        }
        default:
          throw error(`Unsupported method ${method}`, 4200);
      }
    },
    on(ev, f) {
      oyentes[ev]?.add(f);
    },
    removeListener(ev, f) {
      oyentes[ev]?.delete(f);
    },
  };
}
