// H10X Lend en Arc · testnet (web v0.1, a partir de hlend-web v0.7). Lee la plataforma del RPC público de Arc testnet
// con la Lente: una sola llamada para los 11 mercados y sus oráculos, otra para las posiciones de la cuenta y otra para
// el grifo; los saldos van en un lote JSON-RPC. Si el usuario conecta una wallet del navegador (EIP-1193, descubiertas
// con EIP-6963: MetaMask, Rabby y las demás), prepara las operaciones (grifo, depositar, pedir, devolver, retirar), las
// prueba en seco contra el RPC antes de pedir nada a la wallet y explica el motivo si la red las rechazaría. Desde el
// móvil sin wallet en el navegador (Safari, Chrome), WalletConnect conecta la app de la wallet (MetaMask y las demás)
// sin salir de la página: ese módulo (cartera.js) solo se descarga al elegirlo. Las firma y envía la wallet: esta página
// no ve ni guarda claves.
import { CFG } from './config.js?v=4';

const WAD = 10n ** 18n;
const REFRESCO_GLOBAL_MS = 60_000;
const REFRESCO_USUARIO_MS = 30_000;
/** Los registros (eventos del oráculo y subastas) se leen una vez de cada tres refrescos. */
const EVENTOS_CADA = 3;
const MAX_PARALELO = 6;

const SEL = {
  lenteMercados: '0xbbd4d7f4', // mercados(address,bytes32[])
  lentePosiciones: '0x2832fb9c', // posiciones(address,address,bytes32[],address[])
  lenteGrifo: '0x4550ebe7', // grifo(address,address,address[])
  balanceOf: '0x70a08231', // balanceOf(address)
  approve: '0x095ea7b3', // approve(address,uint256)
  supplyCollateral: '0x238d6579', // supplyCollateral((address,address,address,address,uint256),uint256,address,bytes)
  withdrawCollateral: '0x8720316d', // withdrawCollateral((…),uint256,address,address)
  borrow: '0x50d8cd4b', // borrow((…),uint256,uint256,address,address)
  repay: '0x20b76e81', // repay((…),uint256,uint256,address,bytes)
  supply: '0xa99aad89', // supply((…),uint256,uint256,address,bytes)
  withdraw: '0x5c2bea49', // withdraw((…),uint256,uint256,address,address)
  setAuthorization: '0xeecea000', // setAuthorization(address,bool)
  pedir: '0xde42e1ac', // GrifoPorToken.pedir(address)
  pedirVarios: '0xdba89d1c', // GrifoPorToken.pedirVarios(address[])
  // v0.4
  escudoEstado: '0xab2a2f1a', // EscudoH10X.estado(address,(…))
  escudoDepositar: '0xea4120ef', // EscudoH10X.depositar((…),uint256,uint256,uint256)
  escudoRetirar: '0x98435762', // EscudoH10X.retirar((…),uint256)
  leerFuente: '0xb38f9adf', // IFuente.leer()
  depositForBurnWithHook: '0x779b432d', // TokenMessengerV2.depositForBurnWithHook(uint256,uint32,bytes32,address,bytes32,uint256,uint32,bytes)
};
/** Campos por elemento de la Lente (Lente.sol: CAMPOS_MERCADO, CAMPOS_POSICION, CAMPOS_GRIFO). */
const CAMPOS = { mercado: 27, posicion: 4, grifo: 2 };
const FUENTES = ['chainlink', 'sodax'];

const TOPIC = {
  iniciado: '0x9cd255983b1553f5141f588901bd753f9d2c507280e78b0cc74f51a8ca997a9e',
  actualizado: '0x3c1ac7c1fe7237ae9dd2379e729f7ee7b0c30aa88e8481d7b1012a9ca99c8d06',
  frenoPuesto: '0xf72c83be9b47fe1e509dc65643533ad26c5009b1cc41148103421e32304edc8f',
  frenoQuitado: '0xba9c12b703338e2211a4ea6e89ea839cbfa03850db1af6aaad4673a057aebf92',
  multiplicador: '0xd53af115feb4a1f9f1402c9dfd8b6007bb912c068f83cbf0ed37c1e41d55e135',
  movimiento: '0x85682c169d4ba1679e32402ef6948907196a561666d511cc7f61a8cb13025225',
  cierre: '0xe770522f39e66f2e6b339799bd17ebd5bf001616bc0490aae9b58d12630806d1',
  subastada: '0x1aad0ba12da79bedc84f2d5dc54eca31c337007ec1e8b178ed4b9c6ce75cd28c',
  bonusAplicado: '0x00b28df08c155fef5f59ecd904ccc7d09fdba8d59273eb82072a0fb201203d69',
  preLiquidate: '0xd5b01f148b35d6069b626af105bf8881bc2e30ee1ce3de4630903abab0ba8580',
  subastaAbierta: '0xde65ee522a2ed48e8451122306d91d0693c65f9f6c3e76d62a2de5bebf771f3e',
  subastaCerrada: '0x40e32330aa436e2983c209dce0c9e85ebc4234539fb1d277b6edfe46fbb73e42',
};

/** Errores de los contratos que se explican al usuario (selector → clave de texto). */
const ERRORES = {
  '0x01f41259': 'err.cerrado',
  '0xfc1f57ca': 'err.desacuerdo',
  '0xf72e6936': 'err.sinIniciar',
  '0xd7e9951b': 'err.frenado',
  '0xbe68ce7b': 'err.evento',
  '0x6811453c': 'err.guardian',
  '0xd634d3f0': 'err.exclusiva',
  '0x829c5899': 'err.espera', // GrifoPorToken.EsperaHasta(token, fecha)
  '0xdbd053de': 'err.grifo', // GrifoPorToken.TokenDesconocido(token)
};
const ERRORES_MORPHO = {
  'insufficient collateral': 'err.garantia',
  'insufficient liquidity': 'err.liquidez',
  'transferFrom reverted': 'err.transfer',
  'transfer reverted': 'err.transfer',
};

/* TEXTOS */

const T = {
  en: {
    'nav.panel': 'Dashboard',
    'nav.saltar': 'Skip to content',
    'nav.prestar': 'Lend',
    'pv.titulo': 'Lend',
    'pv.resumen': 'Lending overview',
    'pv.nota': 'Lend USDC or EURC to the stock markets and earn the interest that borrowers pay. Each market is isolated: what you lend in one only backs loans against that stock.',
    'pv.tuTotal': 'You lend',
    'pv.apyMedio': 'Your average APY',
    'pv.alAnio': 'Estimated interest per year',
    'pv.total': 'Total lent in the markets',
    'pv.mejor': 'Best supply APY',
    'pv.libreTotal': 'Free liquidity',
    'pv.todos': 'All',
    'pv.garantia': 'Collateral: {s}',
    'pv.depositado': 'Total lent',
    'pv.libre': 'Free liquidity',
    'pv.uso': 'Utilization',
    'pv.tuyo': 'You lend',
    'pv.prestar': 'Lend',
    'pv.retirar': 'Withdraw',
    'pv.riesgo': 'Risk: if a liquidation does not cover a loan, the loss falls on the lenders of that market. The H10X Oracle, the borrowing limit of each collateral group and the Dutch-auction liquidations are there to keep that from happening. Testnet: no real value.',
    'err.cuentaWallet': 'The wallet does not recognise the connected account (it may have switched account or locked itself). Open the wallet, pick the connected account and try again; if it keeps happening, disconnect and connect again.',
    'op.cuentaCambiada': 'The wallet switched to another account ({c}). Check the amounts and try again.',
    'pr.pestana': 'Lend',
    'pr.poner': 'Lend',
    'pr.quitar': 'Withdraw',
    'pr.boton': 'Lend {s}',
    'pr.botonQuitar': 'Withdraw {s}',
    'pr.botonTodo': 'Withdraw all',
    'pr.texto': 'Lend {s} to this market and earn the interest that borrowers pay. You can withdraw it whenever the market has free liquidity.',
    'pr.tuyo': 'You lend {x} {s} in this market.',
    'pr.enWallet': 'In your wallet: {x} {s}',
    'pr.apy': 'Supply APY (now)',
    'pr.uso': 'Market utilization',
    'pr.tuPrestamo': 'You lend',
    'pr.libre': 'Free liquidity',
    'pr.gas': 'It keeps 0.5 USDC in your wallet for network fees.',
    'q.prestar': 'lend {x} {s}',
    'q.retirarPrestamo': 'withdraw {x} {s} you lent',
    'v.prestadoMax': 'Right now you can withdraw at most {x} {s} (what you lend, capped by the free liquidity of the market).',
    'mk.prestar': 'Lend {s}',
    'pos.prestado': 'You lend',
    'pos.prestarBoton': 'Lend',
    'nav.inicio': 'Home',
    'nav.cartera': 'My wallet',
    'nav.puente': 'Bridge',
    'cartera.titulo': 'My wallet',
    'cartera.tokens': 'Your tokens',
    'cartera.tipoPasskey': 'Passkey account · Circle Modular Wallets',
    'cartera.tipoWc': 'WalletConnect · {w}',
    'cartera.total': 'Total value',
    'cartera.desglose': 'Wallet {a} · Collateral {b} · Lent {d} · Debt {c}',
    'cartera.tienesValor': 'You have {x} · {v}',
    'puente.titulo': 'Bridge',
    'puente.nota': 'Bring USDC to Arc from other testnets, or send it out, with Circle CCTP. Native USDC is burned on one chain and minted on the other: no wrapped tokens.',
    'puente.conectar': 'Create an account with Face ID or connect a wallet to move USDC between chains.',
    'puente.cadenas': 'Supported testnets:',
    'portada.mercados': 'Explore markets',
    'guia.titulo': 'Get started in 4 steps',
    'guia.progreso': '{n} of 4 done',
    'guia.conectar': 'First, create an account with Face ID (no app and no seed phrase) or connect the wallet you already use.',
    'guia.otraWallet': 'Connect a wallet',
    'guia.usdc': 'Get test USDC',
    'guia.usdcTexto': "On Circle's faucet, choose Arc Testnet and paste your address. On Arc, USDC pays the network fees and it is what you borrow.",
    'guia.acciones': 'Get test stocks',
    'guia.accionesTexto': 'Free tokenized stocks from our faucet (tNVDA, tAAPL…), once a day per token. They have no value.',
    'guia.accionesEspera': 'You have already asked the faucet today. The tokens are in My wallet.',
    'guia.depositar': 'Deposit collateral',
    'guia.depositarTexto': 'Deposit your stocks in their market. While you have no debt, you can withdraw them at any time.',
    'guia.depositarBoton': 'Deposit {s}',
    'guia.elegirMercado': 'Choose a market',
    'guia.pedir': 'Borrow USDC',
    'guia.pedirTexto': 'Borrow against your collateral, below the safe limit. You can repay whenever you want.',
    'guia.pedirBoton': 'Borrow {s}',
    'guia.listo': 'All set. Next: turn on auto-repay, so the protector agent repays part of the loan before a liquidation.',
    'guia.escudoBoton': 'Turn on auto-repay',
    'guia.verCartera': 'Go to My wallet',
    'pos.titulo': 'Your positions',
    'pos.vacio': 'No positions yet. Follow the 4-step guide or pick a market.',
    'pos.guia': 'Start the guide',
    'pos.mercados': 'See markets',
    'pos.garantia': 'Collateral',
    'pos.deuda': 'Debt',
    'pos.uso': 'Limit used: {p}',
    'pos.liq': 'Liquidation at {x}',
    'pos.escudo': 'Auto-repay on · budget {x} {s}',
    'pos.escudoBoton': 'Auto-repay',
    'pos.pedir': 'Borrow',
    'act.titulo': 'Recent activity',
    'act.nota': 'From this browser',
    'act.vacio': 'Your transactions from this browser will show up here.',
    'act.todo': 'See everything on the explorer',
    'grifo.unaVez': 'One request per token per day',
    'grifo.tienes': 'You have {x}',
    'grifo.pedir': 'Get {n}',
    'grifo.espera': 'In {h}',
    'grifo.vacio': 'Faucet empty',
    'grifo.todos': 'Get all {n}',
    'grupo.fondos': 'Funds',
    'exp.g.todos': 'All',
    'exp.g.A': 'Group A',
    'exp.g.B': 'Group B',
    'exp.g.C': 'Group C',
    'exp.g.fondos': 'Funds',
    'exp.g.fuera': 'Not accepted',
    'exp.sinGrupo': 'No group',
    'fuente.sodax': 'SODAX',
    'como.titulo': 'How it works',
    'pie.fuentes': 'Fonts (OFL)',
    'cab.conectar': 'Connect wallet',
    'portada.badge': 'Arc testnet · test tokens with no value',
    'portada.t1': 'Borrow USDC against your ',
    'portada.t2': 'tokenized',
    'portada.t3': ' stocks.',
    'portada.como': 'How it works',
    'cifra.mercados': 'isolated markets',
    'cifra.pruebas': 'contract tests',
    'cifra.aperturas': 'market openings analysed',
    'cifra.grupos': 'collateral groups',
    'cifra.morpho': 'lines changed in Morpho',
    'panel.titulo': 'Dashboard',
    'panel.resGarantia': 'Collateral value',
    'panel.resDeuda': 'Debt',
    'panel.resSalud': 'Lowest health factor',
    'panel.resPuedes': 'You can still borrow',
    'panel.tusGarantias': 'Your collateral',
    'panel.tusPrestamos': 'Your loans',
    'panel.sinGarantia': 'No collateral yet. Get test tokens and deposit them in a market.',
    'panel.sinPrestamos': 'No loans yet.',
    'panel.gestionar': 'Manage',
    'retirados.titulo': 'Collateral in retired markets',
    'retirados.texto':
      'These markets belong to an earlier version of the testnet platform. Their oracle is closed, so nobody can borrow or liquidate there, but you can always take your collateral back.',
    'retirados.recuperar': 'Withdraw',
    'retirados.conDeuda': 'Repay the debt in this market before withdrawing.',
    'retirados.mercado': '{s} market ({v})',
    'panel.conMercado': 'against {s}',
    'salud.titulo': 'Health factor',
    'salud.ayuda': 'Collateral × price × LLTV ÷ debt. Below 1.00 the position can be liquidated.',
    'v.cerrar': 'Close',
    'v.resumen': 'Transaction overview',
    'v.maxSeguro': 'safe max',
    'v.enWallet': 'In your wallet: {x} {s}',
    'v.enMercado': 'Deposited: {x} {s}',
    'v.deudaActual': 'Debt: {x} {s}',
    'v.ahora': 'now',
    'v.despues': 'after',
    'v.proteccionCorta': 'Protection',
    'nav.app': 'App',
    'nav.oraculo': 'Oracle',
    'nav.mercados': 'Markets',
    'nav.subastas': 'Auctions',
    'nav.pruebas': 'Tests',
    'portada.titulo': 'Borrow USDC against tokenized stocks on Arc',
    'portada.texto':
      'Isolated markets on Morpho Blue, an oracle that understands market hours and stock splits, and liquidations sold by Dutch auction so the borrower keeps the difference.',
    'portada.sello1': 'Testnet prototype · test tokens with no value',
    'portada.sello2': 'Reviewed by the team',
    'portada.abrir': 'Open the dashboard',
    'como.t1': 'Morpho Blue, unmodified',
    'como.p1': 'Each stock is its own isolated market. A bad price in one market cannot drain the others.',
    'como.t2': 'H10X Oracle',
    'como.p2':
      'Combines independent price sources, refuses stale or disputed prices, delays sudden jumps and never accepts a stock split on its own.',
    'como.t3': 'Dutch-auction liquidations',
    'como.p3':
      'The bonus starts at 0% and rises over time, so it is set by the liquidator who settles for the least, and the rest goes back to the borrower.',
    'como.t4': 'Collateral groups from real data',
    'como.p4':
      "Each stock's borrowing limit comes from its worst market openings of the last 10 years (85,280 measured), and we check it out of sample: calibrated on 2016–2021, tested on 2022–2026.",
    'app.titulo': 'Try it on testnet',
    'app.intro': 'Connect an EVM wallet (MetaMask, Rabby and others) on Arc testnet. Get test USDC from Circle\'s faucet (on Arc it also pays the network fees) and free test stocks here, deposit them as collateral and borrow USDC. Nothing here has real value.',
    'app.conectar': 'Connect wallet',
    'app.conectando': 'Connecting…',
    'app.otraWallet': 'Browser wallet',
    'app.desconectar': 'Disconnect',
    'app.cuenta': 'Account {c}',
    'app.copiar': 'Copy address',
    'app.copiada': 'Copied ✓',
    'app.copiarFallo': 'Select it and copy it by hand',
    'app.redTestnet': 'Your wallet will be asked to switch to Arc testnet (chain 5042002).',
    'app.tokens': 'Test-token faucet',
    'app.mercadoCerradoAviso': 'Borrowing needs a live price. Prices are published during US market hours (Mon–Fri, 15:30–22:00 CET).',
    'app.garantia': 'Collateral',
    'app.deuda': 'Debt',
    'app.ltv': 'Loan-to-value',
    'app.liq': 'Liquidation price',
    'app.precioRef': 'reference price',
    'app.sodaxPrecio': 'Indicative price outside market hours: {p} (SODAX, {h}).',
    'app.sodaxLtv': 'At that price your LTV would be {l}, with liquidation at {lltv}.',
    'app.sodaxNota': 'Information only: it does not move the oracle. At the open the oracle uses the market price, and a jump of more than 5% triggers a 15-minute brake before any liquidation.',
    'app.cantidad': 'Amount',
    'app.depositar': 'Deposit',
    'app.retirar': 'Withdraw',
    'app.pedir': 'Borrow',
    'app.devolver': 'Repay',
    'app.devolverTodo': 'Repay all',
    'app.max': 'max',
    'app.puedesPedir': 'You can borrow up to {x} {s} (recommended: {y}, LTV {p}).',
    'app.liquidez': 'Available in the market: {x} {s}',
    'app.proteccion': 'Auction pre-liquidation',
    'app.proteccionTexto':
      'If your LTV enters the warning band ({a}–{b}), part of your debt is repaid in a Dutch auction with a bonus that starts at 0%, instead of waiting for a full liquidation with a {c} bonus.',
    'app.activar': 'Turn on',
    'app.desactivar': 'Turn off',
    'pk.crear': "Create account with Face ID (passkey)",
    'pk.entrar': "Sign in with passkey",
    'pk.confirmarLote': "Confirm with your passkey: {q} ({n} steps in one, gas sponsored by Circle)",
    'es.pestana': "Auto-repay",
    'es.titulo': "Auto-repay shield",
    'es.texto': "Leave a budget here. If your health factor falls below the trigger, the H10X agent repays part of your debt with that budget, back to the target, before any liquidation. It earns 0.2% of what it repays. You can withdraw the budget at any time; nobody else can.",
    'es.presupuesto': "Budget",
    'es.anadir': "Add to budget",
    'es.umbral': "Trigger (health factor)",
    'es.objetivo': "Target (health factor)",
    'es.factor': "Health factor now",
    'es.sinPrecio': "no price (market closed)",
    'es.activar': "Turn on auto-repay",
    'es.anadirBoton': "Add budget",
    'es.retirar': "Withdraw budget",
    'es.sinSaldo': "You don’t have that much {s} in your wallet.",
    'es.limites': "The trigger must be at least 1.02 and the target above it (5 at most).",
    'es.aprobar': "allow {x} {s}",
    'es.que': "protect {m} with {x} {s}",
    'es.retirarQue': "withdraw the auto-repay budget of {m}",
    'cc.titulo': "Move USDC between chains",
    'cc.texto': "Native USDC with Circle CCTP: burned on one chain and minted on the other, no wrapped tokens. Circle’s Forwarding Service completes the arrival for you (the fee is shown in your wallet).",
    'cc.traer': "Bring to Arc",
    'cc.enviar': "Send from Arc",
    'cc.traerBoton': "Bring USDC to Arc",
    'cc.enviarBoton': "Send USDC",
    'cc.traerQue': "bring {x} USDC from {c} to Arc",
    'cc.enviarQue': "send {x} USDC from Arc to {c}",
    'cc.passkey': "Your passkey account only lives on Arc. To fund it from another chain, send USDC with CCTP to {d}.",
    'cc.cambiando': "Switching your wallet to {c}…",
    'cc.sinTarifa': "Could not get the CCTP fee ({m}).",
    'cc.sinReenvio': "this route has no forwarding",
    'cc.sinSaldoOrigen': "You have {x} USDC on {c}; {y} USDC are needed (amount + fee).",
    'cc.sinRecibo': "No receipt from {c} yet: check your wallet.",
    'cc.fallo': "The transaction failed on {c}.",
    'cc.enCamino': "Burned on {c}. Circle is attesting it and will mint it on Arc.",
    'cc.siguiendo': "Waiting for Circle to deliver it (usually under a minute)…",
    'cc.llegado': "Delivered on {c}.",
    'cc.tarda': "It is taking longer than usual; it will arrive on its own.",
    'app.activada': 'On',
    'app.desactivada': 'Off',
    'op.confirmar': 'Confirm in your wallet: {q} ({i}/{n})',
    'op.esperando': 'Waiting for Arc… ({q})',
    'op.hecho': 'Done: {q}.',
    'op.error': 'It did not go through: {m}',
    'op.rechazada': 'You rejected it in the wallet.',
    'op.ver': 'View on the explorer',
    'q.grifo': 'get {r} from the faucet',
    'q.aprobar': 'allow Morpho to move {x} {s}',
    'q.depositar': 'deposit {x} {s}',
    'q.retirar': 'withdraw {x} {s}',
    'q.recuperar': 'withdraw {x} {s} from the retired market',
    'q.pedir': 'borrow {x} {s}',
    'q.devolver': 'repay {x} {s}',
    'q.proteccion': 'auction pre-liquidation',
    'v.cantidad': 'Enter a valid amount.',
    'v.saldo': 'You do not have that much {s}.',
    'v.garantiaMax': 'You can withdraw at most {x} {s} with your current debt.',
    'v.pedirMax': 'That would take your loan above the limit (max {x} {s}).',
    'v.liquidez': 'The market only has {x} {s} available.',
    'v.deudaMax': 'Your debt is {x} {s}.',
    'v.cerrado': 'The market is closed right now: {e}',
    'err.cerrado': 'the market is closed (no recent price).',
    'err.desacuerdo': 'the price sources disagree.',
    'err.sinIniciar': 'the oracle has no price yet.',
    'err.frenado': 'a sudden price move is being held by the brake.',
    'err.evento': 'a possible corporate action is waiting for the guardian.',
    'err.guardian': 'the guardian closed the market.',
    'err.exclusiva': 'auction exclusivity: only the auction can use the new price for a few minutes.',
    'err.espera': 'you already got that token today.',
    'err.grifo': 'the faucet does not hand out that token.',
    'err.garantia': 'not enough collateral for that.',
    'err.liquidez': 'not enough liquidity in the market.',
    'err.transfer': 'a token transfer failed (allowance or balance).',
    'err.desconocido': 'transaction failed ({c}).',
    'err.tiempo': 'no receipt from Arc after two minutes. Check the explorer.',
    'nav.cargando': 'Reading Arc testnet…',
    'oraculo.titulo': 'H10X Oracle, live on testnet',
    'oraculo.nota':
      'Prices from Chainlink (Arbitrum) and SODAX, published during US market hours. When no source has a recent price, the market is closed: borrowing and liquidations pause, while repaying and adding collateral always work.',
    'mercados.titulo': 'Markets',
    'mk.resumen': 'Market overview',
    'mk.cuenta': '{n} isolated markets on Arc testnet',
    'mk.tamano': 'Total market size',
    'mk.tamanoNota': 'USDC supplied plus collateral',
    'mk.disponible': 'Total available',
    'mk.prestadoTotal': 'Total borrowed',
    'mk.buscar': 'Search by name or ticker',
    'mk.filtros': 'Filters',
    'mk.categorias': 'Categories',
    'mk.todas': 'All',
    'mk.riesgo': 'Collateral group',
    'mk.riesgoNota': "Each stock's group comes from its worst market openings of the last 10 years: liquidation LTV of 62.5% in group A, 55% in B, 50% in C and 77% for index funds.",
    'mk.nada': 'No market matches.',
    'mk.suministrado': 'Total supplied',
    'mk.apyDeposito': 'Supply APY',
    'mk.prestado': 'Total borrowed',
    'mk.apyVariable': 'Variable APY',
    'mk.garantia': 'Collateral deposited',
    'mk.liquidez': 'Available liquidity',
    'mk.detalles': 'View details',
    'mk.ocultar': 'Hide details',
    'mk.franja': 'Pre-liquidation from LTV',
    'mk.grupo': 'Collateral group',
    'mk.peor': 'worst opening in 10 years −{p}',
    'mk.tuPosicion': 'Your position',
    'mk.tuGarantia': 'Your collateral',
    'mk.tuDeuda': 'Your debt',
    'mk.enWallet': 'In your wallet',
    'mk.salud': 'Health factor',
    'mk.depositar': 'Deposit collateral',
    'mk.pedir': 'Borrow',
    'mk.devolver': 'Repay',
    'mk.retirar': 'Withdraw',
    'mk.verOraculo': 'Oracle on the explorer',
    'mk.verToken': 'Token on the explorer',
    'subastas.titulo': 'Recent auctions (testnet)',
    'subastas.nota':
      'Every liquidation goes through a Dutch auction. Here you can see the bonus the winner accepted and what went back to the borrower.',
    'pruebas.titulo': 'What we have tested',
    'pruebas.p1': 'contracts deployed on Arc testnet, every one with its source verified on Sourcify (creation and deployed bytecode match).',
    'pruebas.p2': 'H10X Oracle on Hedera testnet, with the same contracts: sources in disagreement, a 10% drop held by the brake, and a 10:1 split with no liquidations.',
    'pruebas.p3': 'Auctions on Hedera testnet: a pre-liquidation at 2.08% instead of 5%, and 5% instead of 15% after a sharp drop, with the rest returned to the borrower.',
    'pruebas.p4': 'Platform: 11 markets across the four collateral groups, prices published in batches during US market hours, every oracle updated in one transaction and a per-token faucet.',
    'pruebas.p5': 'contract tests, with fuzzing and invariants, plus Arc-specific ones: USDC as an ERC-20 with a blocklist, and the full deployment script.',
    'pronto.titulo': 'Coming next',
    'pronto.p1': 'Chainlink read directly on Arc (Data Feeds and Data Streams) as the price source',
    'pronto.p4': 'An H10X Earn vault: deposit USDC and it is lent across the stock markets, with a cap per market',
    'pronto.p2': 'An open-source reference liquidation bot',
    'pronto.p3': 'Collateral from tokenized stocks issued on Arc, as they arrive',
    'pie.texto':
      'Testnet prototype, reviewed by the team. Test tokens have no value and are not shares. Nothing here is an offer of securities or investment advice.',
    'pie.hecho': 'Built by H10X team with Morpho Blue (unmodified) on Arc.',
    'pie.licencias': 'Third-party licenses',
    'comun.error': 'Could not read Arc testnet right now. Trying again shortly.',
    'comun.actualizado': 'Updated {h}',
    'comun.vacio': 'Nothing yet.',
    'comun.verHashscan': 'View on the explorer',
    'estado.abierto': 'Open',
    'estado.cerrado': 'Market closed: no recent prices',
    'estado.desacuerdo': 'Sources disagree: borrowing paused',
    'estado.guardian': 'Closed by the guardian',
    'estado.sinIniciar': 'Waiting for the first price',
    'estado.pendiente': 'Jump detected: waiting for an update',
    'estado.frenado': 'Brake: new price accepted from {h}',
    'estado.exclusiva': 'Auction exclusivity until {h}',
    'estado.evento': 'Possible corporate action: waiting for the guardian',
    'estado.sinIniciarNota': 'The price feeder publishes during US market hours (Mon–Fri, 15:30–22:00 CET). Until then you can get test tokens and deposit collateral.',
    'oraculo.grupo': 'Group {g}',
    'oraculo.precio': 'Source price',
    'oraculo.ema': 'Moving average',
    'oraculo.desviacion': 'Deviation',
    'oraculo.fuentes': 'Sources',
    'fuente.chainlink': 'Chainlink (Arbitrum)',
    'fuente.manual': 'Manual price (demo)',
    'mk.demo': 'Demo · manual price',
    'mk.keeper': 'Liquidation keeper',
    'mk.demoNota': 'Demo market: test token with a price we set by hand to show the Dutch auctions and the keeper live. No faucet.',
    'fuente.segunda': 'SODAX',
    'fuente.pyth': 'Pyth on Arc',
    'oraculo.sinPrecio': 'no price',
    'oraculo.hace': '{t} ago',
    'oraculo.viejo': 'stale',
    'ev.ultimos': 'Latest oracle events',
    'mercado.uso': 'Utilization',
    'mercado.lltv': 'Liquidation LTV (LLTV)',
    'mercado.bonus': 'Max. liquidation bonus',
    'ev.subastada': '{m}: auction after a sharp drop; the winner accepted a {b} bonus (Morpho pays {max}). {dev} {gar} went back to the borrower.',
    'ev.preliq': '{m}: pre-liquidation auction; {rep} {pre} repaid with a {b} bonus (maximum {max}).',
    'ev.abierta': '{m}: a pre-liquidation auction opened (the position entered the warning band).',
    'ev.cerrada': '{m}: auction closed, the position is healthy again.',
    'ev.iniciado': 'Oracle started at {p}.',
    'ev.actualizado': 'Price {p}, moving average {e}.',
    'ev.frenoPuesto': 'Brake on: price {p} is {d} away from the average {e}.',
    'ev.frenoQuitado': 'Brake off at {p}.',
    'ev.frenoConfirmado': 'Brake window over: new price {p} accepted.',
    'ev.multiplicador': 'Guardian adjusted shares per token to {m} (price {p}).',
    'ev.movimiento': 'Guardian accepted a real move to {p}.',
    'ev.cierre': 'Emergency close: {on}.',
    'ev.on': 'on',
    'ev.off': 'off',
    'app.usdc': '{h} USDC (it also pays the fees)',
    'app.sinUsdc': 'You need testnet USDC: on Arc it pays the network fees, and it is what you borrow and repay.',
    'app.grifoUsdc': 'Get testnet USDC (Circle faucet)',
    'app.elegirWallet': 'Choose your wallet:',
    'app.sinWallet': 'No wallet in this browser. Connect your wallet app with WalletConnect and stay on this page, or open the page inside the app.',
    'app.abrirMetamask': 'Open in the MetaMask browser',
    'app.redMal': 'Your wallet is on another network. Switch to Arc testnet to continue.',
    'app.cambiarRed': 'Switch to Arc testnet',
    'op.simulando': 'Checking it against the network: {q}',
    'err.revertida': 'the network rejected it.',
    'mk.verCodigo': 'Verified source (Sourcify)',
    'grifo.usdc': 'Circle faucet',
    'grifo.usdcNota': 'USDC comes from Circle\'s official faucet; the stocks, from ours.',
    'pie.codigo': 'Verified source',
    'app.walletConnect': 'WalletConnect (mobile app or QR)',
    'app.conectarMovil': 'Connect your wallet app (MetaMask…)',
    'op.abrirWallet': 'Open {w} to confirm',
    'op.laWallet': 'your wallet',
    'v.cerrarAviso': 'Close',
  },
  es: {
    'nav.panel': 'Panel',
    'nav.saltar': 'Ir al contenido',
    'nav.prestar': 'Prestar',
    'pv.titulo': 'Prestar',
    'pv.resumen': 'Resumen para prestamistas',
    'pv.nota': 'Presta USDC o EURC a los mercados de acciones y gana el interés que pagan quienes piden prestado. Cada mercado está aislado: lo que prestas en uno solo respalda préstamos contra esa acción.',
    'pv.tuTotal': 'Prestas',
    'pv.apyMedio': 'Tu APY medio',
    'pv.alAnio': 'Interés estimado al año',
    'pv.total': 'Total prestado en los mercados',
    'pv.mejor': 'Mejor APY de depósito',
    'pv.libreTotal': 'Liquidez libre',
    'pv.todos': 'Todos',
    'pv.garantia': 'Garantía: {s}',
    'pv.depositado': 'Total prestado',
    'pv.libre': 'Liquidez libre',
    'pv.uso': 'Uso',
    'pv.tuyo': 'Prestas',
    'pv.prestar': 'Prestar',
    'pv.retirar': 'Retirar',
    'pv.riesgo': 'Riesgo: si una liquidación no cubre un préstamo, la pérdida la asumen quienes prestan en ese mercado. El oráculo H10X, el límite de cada grupo de garantía y las liquidaciones por subasta holandesa están para que no pase. Testnet: sin valor real.',
    'err.cuentaWallet': 'La wallet no reconoce la cuenta conectada (puede que haya cambiado de cuenta o se haya bloqueado). Abre la wallet, elige la cuenta conectada y vuelve a intentarlo; si sigue pasando, desconecta y conecta otra vez.',
    'op.cuentaCambiada': 'La wallet ha cambiado a otra cuenta ({c}). Revisa las cantidades y vuelve a intentarlo.',
    'pr.pestana': 'Prestar',
    'pr.poner': 'Prestar',
    'pr.quitar': 'Retirar',
    'pr.boton': 'Prestar {s}',
    'pr.botonQuitar': 'Retirar {s}',
    'pr.botonTodo': 'Retirar todo',
    'pr.texto': 'Presta {s} a este mercado y gana el interés que pagan quienes piden prestado. Puedes retirarlo cuando el mercado tenga liquidez libre.',
    'pr.tuyo': 'Prestas {x} {s} en este mercado.',
    'pr.enWallet': 'En tu wallet: {x} {s}',
    'pr.apy': 'APY de depósito (ahora)',
    'pr.uso': 'Uso del mercado',
    'pr.tuPrestamo': 'Prestas',
    'pr.libre': 'Liquidez libre',
    'pr.gas': 'Deja 0,5 USDC en tu wallet para las comisiones de la red.',
    'q.prestar': 'prestar {x} {s}',
    'q.retirarPrestamo': 'retirar {x} {s} prestados',
    'v.prestadoMax': 'Ahora puedes retirar como mucho {x} {s} (lo que prestas, con el tope de la liquidez libre del mercado).',
    'mk.prestar': 'Prestar {s}',
    'pos.prestado': 'Prestas',
    'pos.prestarBoton': 'Prestar',
    'nav.inicio': 'Inicio',
    'nav.cartera': 'Mi cartera',
    'nav.puente': 'Puente',
    'cartera.titulo': 'Mi cartera',
    'cartera.tokens': 'Tus tokens',
    'cartera.tipoPasskey': 'Cuenta con passkey · Circle Modular Wallets',
    'cartera.tipoWc': 'WalletConnect · {w}',
    'cartera.total': 'Valor total',
    'cartera.desglose': 'Wallet {a} · Garantía {b} · Prestado {d} · Deuda {c}',
    'cartera.tienesValor': 'Tienes {x} · {v}',
    'puente.titulo': 'Puente',
    'puente.nota': 'Trae USDC a Arc desde otras testnets, o envíalo fuera, con Circle CCTP. El USDC nativo se quema en una cadena y se emite en la otra: sin tokens envueltos.',
    'puente.conectar': 'Crea una cuenta con Face ID o conecta una wallet para mover USDC entre cadenas.',
    'puente.cadenas': 'Testnets disponibles:',
    'portada.mercados': 'Ver los mercados',
    'guia.titulo': 'Empieza en 4 pasos',
    'guia.progreso': '{n} de 4 hechos',
    'guia.conectar': 'Primero, crea una cuenta con Face ID (sin app y sin frase semilla) o conecta la wallet que ya usas.',
    'guia.otraWallet': 'Conectar una wallet',
    'guia.usdc': 'Consigue USDC de prueba',
    'guia.usdcTexto': 'En el grifo de Circle, elige Arc Testnet y pega tu dirección. En Arc, el USDC paga las comisiones de la red y es lo que pides prestado.',
    'guia.acciones': 'Consigue acciones de prueba',
    'guia.accionesTexto': 'Acciones tokenizadas gratis de nuestro grifo (tNVDA, tAAPL…), una vez al día por token. No tienen valor.',
    'guia.accionesEspera': 'Hoy ya has pedido al grifo. Los tokens están en Mi cartera.',
    'guia.depositar': 'Deposita garantía',
    'guia.depositarTexto': 'Deposita tus acciones en su mercado. Mientras no tengas deuda, puedes retirarlas cuando quieras.',
    'guia.depositarBoton': 'Depositar {s}',
    'guia.elegirMercado': 'Elegir mercado',
    'guia.pedir': 'Pide USDC prestado',
    'guia.pedirTexto': 'Pide prestado con tu garantía, por debajo del límite seguro. Puedes devolverlo cuando quieras.',
    'guia.pedirBoton': 'Pedir {s}',
    'guia.listo': 'Todo listo. Siguiente: activa la auto-devolución, para que el agente protector devuelva parte del préstamo antes de una liquidación.',
    'guia.escudoBoton': 'Activar la auto-devolución',
    'guia.verCartera': 'Ir a Mi cartera',
    'pos.titulo': 'Tus posiciones',
    'pos.vacio': 'Aún no tienes posiciones. Sigue la guía de 4 pasos o elige un mercado.',
    'pos.guia': 'Empezar la guía',
    'pos.mercados': 'Ver los mercados',
    'pos.garantia': 'Garantía',
    'pos.deuda': 'Deuda',
    'pos.uso': 'Límite usado: {p}',
    'pos.liq': 'Liquidación a {x}',
    'pos.escudo': 'Auto-devolución activa · presupuesto {x} {s}',
    'pos.escudoBoton': 'Auto-devolución',
    'pos.pedir': 'Pedir',
    'act.titulo': 'Actividad reciente',
    'act.nota': 'Desde este navegador',
    'act.vacio': 'Aquí verás las transacciones que hagas desde este navegador.',
    'act.todo': 'Verlo todo en el explorador',
    'grifo.unaVez': 'Una petición al día por token',
    'grifo.tienes': 'Tienes {x}',
    'grifo.pedir': 'Pedir {n}',
    'grifo.espera': 'En {h}',
    'grifo.vacio': 'Grifo vacío',
    'grifo.todos': 'Pedir los {n}',
    'grupo.fondos': 'Fondos',
    'exp.g.todos': 'Todos',
    'exp.g.A': 'Grupo A',
    'exp.g.B': 'Grupo B',
    'exp.g.C': 'Grupo C',
    'exp.g.fondos': 'Fondos',
    'exp.g.fuera': 'No admitidos',
    'exp.sinGrupo': 'Sin grupo',
    'fuente.sodax': 'SODAX',
    'como.titulo': 'Cómo funciona',
    'pie.fuentes': 'Fuentes (OFL)',
    'cab.conectar': 'Conectar wallet',
    'portada.badge': 'Arc testnet · tokens de prueba sin valor',
    'portada.t1': 'Pide USDC con tus acciones ',
    'portada.t2': 'tokenizadas',
    'portada.t3': ' como garantía.',
    'portada.como': 'Cómo funciona',
    'cifra.mercados': 'mercados aislados',
    'cifra.pruebas': 'pruebas de contratos',
    'cifra.aperturas': 'aperturas de bolsa analizadas',
    'cifra.grupos': 'grupos de garantía',
    'cifra.morpho': 'líneas cambiadas en Morpho',
    'panel.titulo': 'Panel',
    'panel.resGarantia': 'Valor de la garantía',
    'panel.resDeuda': 'Deuda',
    'panel.resSalud': 'Factor de salud más bajo',
    'panel.resPuedes': 'Aún puedes pedir',
    'panel.tusGarantias': 'Tus garantías',
    'panel.tusPrestamos': 'Tus préstamos',
    'panel.sinGarantia': 'Aún no hay garantía. Pide tokens de prueba y deposítalos en un mercado.',
    'panel.sinPrestamos': 'Aún no has pedido nada.',
    'panel.gestionar': 'Gestionar',
    'retirados.titulo': 'Garantía en mercados retirados',
    'retirados.texto':
      'Estos mercados son de una versión anterior de la plataforma de testnet. Su oráculo está cerrado, así que nadie puede pedir prestado ni liquidar en ellos, pero siempre puedes recuperar tu garantía.',
    'retirados.recuperar': 'Recuperar',
    'retirados.conDeuda': 'Devuelve antes la deuda de este mercado.',
    'retirados.mercado': 'Mercado de {s} ({v})',
    'panel.conMercado': 'con {s}',
    'salud.titulo': 'Factor de salud',
    'salud.ayuda': 'Garantía × precio × LLTV ÷ deuda. Por debajo de 1,00, la posición se puede liquidar.',
    'v.cerrar': 'Cerrar',
    'v.resumen': 'Resumen de la operación',
    'v.maxSeguro': 'máx. seguro',
    'v.enWallet': 'En tu wallet: {x} {s}',
    'v.enMercado': 'Depositado: {x} {s}',
    'v.deudaActual': 'Deuda: {x} {s}',
    'v.ahora': 'ahora',
    'v.despues': 'después',
    'v.proteccionCorta': 'Protección',
    'nav.app': 'App',
    'nav.oraculo': 'Oráculo',
    'nav.mercados': 'Mercados',
    'nav.subastas': 'Subastas',
    'nav.pruebas': 'Pruebas',
    'portada.titulo': 'Pide USDC con tus acciones tokenizadas en Arc',
    'portada.texto':
      'Mercados aislados sobre Morpho Blue, un oráculo que entiende el horario de la bolsa y los splits, y liquidaciones por subasta holandesa para que el prestatario recupere la diferencia.',
    'portada.sello1': 'Prototipo en testnet · tokens de prueba sin valor',
    'portada.sello2': 'Revisado por el equipo',
    'portada.abrir': 'Abrir el panel',
    'como.t1': 'Morpho Blue, sin modificar',
    'como.p1': 'Cada acción es un mercado aislado. Un precio erróneo en un mercado no puede vaciar los demás.',
    'como.t2': 'H10X Oracle',
    'como.p2':
      'Combina fuentes de precio independientes, rechaza precios viejos o en desacuerdo, retrasa los saltos bruscos y nunca acepta un split solo.',
    'como.t3': 'Liquidaciones a la holandesa',
    'como.p3':
      'La bonificación empieza en el 0 % y sube con el tiempo, así que la fija el liquidador que se conforma con menos, y el resto vuelve al prestatario.',
    'como.t4': 'Grupos de garantía con datos reales',
    'como.p4':
      'El límite de préstamo de cada acción sale de sus peores aperturas de bolsa en 10 años (85.280 medidas), y lo comprobamos fuera de muestra: calibrado con 2016–2021 y probado con 2022–2026.',
    'app.titulo': 'Pruébalo en testnet',
    'app.intro': 'Conecta una wallet EVM (MetaMask, Rabby y otras) en Arc testnet. Pide USDC de prueba en el grifo de Circle (en Arc también paga las comisiones de la red) y acciones de prueba gratis aquí, deposítalas como garantía y pide USDC. Nada de esto tiene valor real.',
    'app.conectar': 'Conectar wallet',
    'app.conectando': 'Conectando…',
    'app.otraWallet': 'Wallet del navegador',
    'app.desconectar': 'Desconectar',
    'app.cuenta': 'Cuenta {c}',
    'app.copiar': 'Copiar dirección',
    'app.copiada': 'Copiada ✓',
    'app.copiarFallo': 'Selecciónala y cópiala a mano',
    'app.redTestnet': 'Se pedirá a tu wallet que cambie a Arc testnet (cadena 5042002).',
    'app.tokens': 'Grifo de tokens de prueba',
    'app.mercadoCerradoAviso': 'Para pedir prestado hace falta un precio en directo. Se publican en horario de la bolsa de EE. UU. (lunes a viernes, 15:30–22:00).',
    'app.garantia': 'Garantía',
    'app.deuda': 'Deuda',
    'app.ltv': 'Préstamo sobre garantía (LTV)',
    'app.liq': 'Precio de liquidación',
    'app.precioRef': 'precio de referencia',
    'app.sodaxPrecio': 'Precio orientativo fuera de horario: {p} (SODAX, {h}).',
    'app.sodaxLtv': 'Con ese precio tu LTV sería del {l}, con liquidación en el {lltv}.',
    'app.sodaxNota': 'Solo informativo: no mueve el oráculo. Al abrir, el oráculo usa el precio de la bolsa, y un salto de más del 5 % pone un freno de 15 minutos antes de cualquier liquidación.',
    'app.cantidad': 'Cantidad',
    'app.depositar': 'Depositar',
    'app.retirar': 'Retirar',
    'app.pedir': 'Pedir',
    'app.devolver': 'Devolver',
    'app.devolverTodo': 'Devolver todo',
    'app.max': 'máx.',
    'app.puedesPedir': 'Puedes pedir hasta {x} {s} (recomendado: {y}, LTV {p}).',
    'app.liquidez': 'Disponible en el mercado: {x} {s}',
    'app.proteccion': 'Pre-liquidación por subasta',
    'app.proteccionTexto':
      'Si tu LTV entra en la franja de aviso ({a}–{b}), se devuelve parte de tu deuda en una subasta holandesa con una bonificación que empieza en el 0 %, en vez de esperar a una liquidación completa con el {c}.',
    'app.activar': 'Activar',
    'app.desactivar': 'Desactivar',
    'pk.crear': "Crear cuenta con Face ID (passkey)",
    'pk.entrar': "Entrar con passkey",
    'pk.confirmarLote': "Confirma con tu passkey: {q} ({n} pasos en uno, gas pagado por Circle)",
    'es.pestana': "Auto-devolución",
    'es.titulo': "Escudo de auto-devolución",
    'es.texto': "Deja aquí un presupuesto. Si tu factor de salud baja del umbral, el agente de H10X devuelve parte de tu deuda con ese presupuesto, hasta el objetivo, antes de cualquier liquidación. Cobra el 0,2 % de lo que devuelve. Puedes retirar el presupuesto cuando quieras; nadie más puede.",
    'es.presupuesto': "Presupuesto",
    'es.anadir': "Añadir al presupuesto",
    'es.umbral': "Umbral (factor de salud)",
    'es.objetivo': "Objetivo (factor de salud)",
    'es.factor': "Factor de salud ahora",
    'es.sinPrecio': "sin precio (mercado cerrado)",
    'es.activar': "Activar auto-devolución",
    'es.anadirBoton': "Añadir presupuesto",
    'es.retirar': "Retirar presupuesto",
    'es.sinSaldo': "No tienes tanto {s} en tu wallet.",
    'es.limites': "El umbral tiene que ser al menos 1,02 y el objetivo mayor (5 como mucho).",
    'es.aprobar': "permitir {x} {s}",
    'es.que': "proteger {m} con {x} {s}",
    'es.retirarQue': "retirar el presupuesto de auto-devolución de {m}",
    'cc.titulo': "Mover USDC entre cadenas",
    'cc.texto': "USDC nativo con Circle CCTP: se quema en una cadena y se emite en la otra, sin tokens envueltos. El Forwarding Service de Circle completa la llegada por ti (la comisión la ves en tu wallet).",
    'cc.traer': "Traer a Arc",
    'cc.enviar': "Enviar desde Arc",
    'cc.traerBoton': "Traer USDC a Arc",
    'cc.enviarBoton': "Enviar USDC",
    'cc.traerQue': "traer {x} USDC de {c} a Arc",
    'cc.enviarQue': "enviar {x} USDC de Arc a {c}",
    'cc.passkey': "Tu cuenta con passkey solo vive en Arc. Para darle fondos desde otra cadena, envía USDC con CCTP a {d}.",
    'cc.cambiando': "Cambiando tu wallet a {c}…",
    'cc.sinTarifa': "No se pudo obtener la comisión de CCTP ({m}).",
    'cc.sinReenvio': "esta ruta no tiene reenvío",
    'cc.sinSaldoOrigen': "Tienes {x} USDC en {c}; hacen falta {y} USDC (cantidad + comisión).",
    'cc.sinRecibo': "Aún no hay recibo en {c}: mira tu wallet.",
    'cc.fallo': "La transacción falló en {c}.",
    'cc.enCamino': "Quemado en {c}. Circle lo está certificando y lo emitirá en Arc.",
    'cc.siguiendo': "Esperando a que Circle lo entregue (suele ser menos de un minuto)…",
    'cc.llegado': "Entregado en {c}.",
    'cc.tarda': "Está tardando más de lo normal; llegará solo.",
    'app.activada': 'Activada',
    'app.desactivada': 'Desactivada',
    'op.confirmar': 'Confirma en tu wallet: {q} ({i}/{n})',
    'op.esperando': 'Esperando a Arc… ({q})',
    'op.hecho': 'Hecho: {q}.',
    'op.error': 'No ha salido: {m}',
    'op.rechazada': 'La has rechazado en la wallet.',
    'op.ver': 'Ver en el explorador',
    'q.grifo': 'pedir {r} al grifo',
    'q.aprobar': 'dejar que Morpho mueva {x} {s}',
    'q.depositar': 'depositar {x} {s}',
    'q.retirar': 'retirar {x} {s}',
    'q.recuperar': 'recuperar {x} {s} del mercado retirado',
    'q.pedir': 'pedir {x} {s}',
    'q.devolver': 'devolver {x} {s}',
    'q.proteccion': 'pre-liquidación por subasta',
    'v.cantidad': 'Escribe una cantidad válida.',
    'v.saldo': 'No tienes tanto {s}.',
    'v.garantiaMax': 'Con tu deuda puedes retirar como mucho {x} {s}.',
    'v.pedirMax': 'Te pasarías del límite (máximo {x} {s}).',
    'v.liquidez': 'El mercado solo tiene {x} {s} disponibles.',
    'v.deudaMax': 'Tu deuda es de {x} {s}.',
    'v.cerrado': 'Ahora mismo el mercado está cerrado: {e}',
    'err.cerrado': 'el mercado está cerrado (sin precio reciente).',
    'err.desacuerdo': 'las fuentes de precio no coinciden.',
    'err.sinIniciar': 'el oráculo aún no tiene precio.',
    'err.frenado': 'el freno está reteniendo un movimiento brusco del precio.',
    'err.evento': 'posible evento corporativo, esperando al guardián.',
    'err.guardian': 'el guardián ha cerrado el mercado.',
    'err.exclusiva': 'exclusiva de la subasta: durante unos minutos solo la subasta puede usar el precio nuevo.',
    'err.espera': 'ya has pedido ese token hoy.',
    'err.grifo': 'el grifo no reparte ese token.',
    'err.garantia': 'no hay garantía suficiente para eso.',
    'err.liquidez': 'no hay liquidez suficiente en el mercado.',
    'err.transfer': 'falló una transferencia de tokens (autorización o saldo).',
    'err.desconocido': 'la transacción ha fallado ({c}).',
    'err.tiempo': 'Arc no ha dado el recibo en dos minutos. Míralo en el explorador.',
    'nav.cargando': 'Leyendo Arc testnet…',
    'oraculo.titulo': 'H10X Oracle en directo (testnet)',
    'oraculo.nota':
      'Precios de Chainlink (Arbitrum) y SODAX, publicados en horario de la bolsa de EE. UU. Si ninguna fuente tiene un precio reciente, el mercado está cerrado: se paran los préstamos y las liquidaciones, y siempre se puede devolver y añadir garantía.',
    'mercados.titulo': 'Mercados',
    'mk.resumen': 'Resumen del mercado',
    'mk.cuenta': '{n} mercados aislados en Arc testnet',
    'mk.tamano': 'Tamaño del mercado',
    'mk.tamanoNota': 'USDC depositados más la garantía',
    'mk.disponible': 'Disponible para pedir',
    'mk.prestadoTotal': 'Total prestado',
    'mk.buscar': 'Busca por nombre o ticker',
    'mk.filtros': 'Filtros',
    'mk.categorias': 'Categorías',
    'mk.todas': 'Todas',
    'mk.riesgo': 'Grupo de garantía',
    'mk.riesgoNota': 'El grupo de cada valor sale de sus peores aperturas de bolsa en 10 años: LTV de liquidación del 62,5 % en el grupo A, del 55 % en el B, del 50 % en el C y del 77 % en los fondos de índices.',
    'mk.nada': 'Ningún mercado coincide.',
    'mk.suministrado': 'Total depositado',
    'mk.apyDeposito': 'APY de depósito',
    'mk.prestado': 'Total prestado',
    'mk.apyVariable': 'APY variable',
    'mk.garantia': 'Garantía depositada',
    'mk.liquidez': 'Liquidez disponible',
    'mk.detalles': 'Ver detalles',
    'mk.ocultar': 'Ocultar detalles',
    'mk.franja': 'Pre-liquidación desde un LTV del',
    'mk.grupo': 'Grupo de garantía',
    'mk.peor': 'peor apertura en 10 años −{p}',
    'mk.tuPosicion': 'Tu posición',
    'mk.tuGarantia': 'Tu garantía',
    'mk.tuDeuda': 'Tu deuda',
    'mk.enWallet': 'En tu wallet',
    'mk.salud': 'Factor de salud',
    'mk.depositar': 'Depositar garantía',
    'mk.pedir': 'Pedir prestado',
    'mk.devolver': 'Devolver',
    'mk.retirar': 'Retirar',
    'mk.verOraculo': 'Oráculo en el explorador',
    'mk.verToken': 'Token en el explorador',
    'subastas.titulo': 'Subastas recientes (testnet)',
    'subastas.nota':
      'Cada liquidación pasa por una subasta holandesa. Aquí se ve la bonificación que aceptó el ganador y lo que volvió al prestatario.',
    'pruebas.titulo': 'Lo que hemos probado',
    'pruebas.p1': 'contratos desplegados en Arc testnet, todos con el código verificado en Sourcify (coinciden el bytecode de creación y el desplegado).',
    'pruebas.p2': 'H10X Oracle en Hedera testnet, con los mismos contratos: fuentes en desacuerdo, una caída del 10 % frenada y un split 10:1 sin liquidaciones.',
    'pruebas.p3': 'Subastas en Hedera testnet: una pre-liquidación al 2,08 % en vez del 5 %, y un 5 % en vez del 15 % tras una caída brusca, con el resto devuelto al prestatario.',
    'pruebas.p4': 'Plataforma: 11 mercados en los cuatro grupos de garantía, precios publicados por lotes en horario de la bolsa de EE. UU., todos los oráculos actualizados en una transacción y un grifo por token.',
    'pruebas.p5': 'pruebas de contratos, con fuzzing e invariantes, y las propias de Arc: el USDC como ERC-20 con lista de bloqueo y el script de despliegue completo.',
    'pronto.titulo': 'Lo próximo',
    'pronto.p1': 'Chainlink leído directamente en Arc (Data Feeds y Data Streams) como fuente de precio',
    'pronto.p4': 'Una bóveda H10X Earn: depositas USDC y se presta entre los mercados de acciones, con un tope por mercado',
    'pronto.p2': 'Un bot de liquidación de referencia, de código abierto',
    'pronto.p3': 'Garantía con las acciones tokenizadas que se emitan en Arc, según vayan llegando',
    'pie.texto':
      'Prototipo en testnet, revisado por el equipo. Los tokens de prueba no tienen valor y no son acciones. Nada de esto es una oferta de valores ni asesoramiento de inversión.',
    'pie.hecho': 'Hecho por H10X team con Morpho Blue (sin modificar) en Arc.',
    'pie.licencias': 'Licencias de terceros',
    'comun.error': 'No se ha podido leer Arc testnet. Se vuelve a intentar en breve.',
    'comun.actualizado': 'Actualizado a las {h}',
    'comun.vacio': 'Todavía nada.',
    'comun.verHashscan': 'Ver en el explorador',
    'estado.abierto': 'Abierto',
    'estado.cerrado': 'Mercado cerrado: sin precios recientes',
    'estado.desacuerdo': 'Fuentes en desacuerdo: préstamos en pausa',
    'estado.guardian': 'Cerrado por el guardián',
    'estado.sinIniciar': 'Esperando el primer precio',
    'estado.pendiente': 'Salto detectado: falta actualizar',
    'estado.frenado': 'Freno: el precio nuevo se acepta desde las {h}',
    'estado.exclusiva': 'Exclusiva de la subasta hasta las {h}',
    'estado.evento': 'Posible evento corporativo: espera al guardián',
    'estado.sinIniciarNota': 'El alimentador publica precios en horario de la bolsa de EE. UU. (lunes a viernes, 15:30–22:00). Mientras, puedes pedir tokens de prueba y depositar garantía.',
    'oraculo.grupo': 'Grupo {g}',
    'oraculo.precio': 'Precio de las fuentes',
    'oraculo.ema': 'Media móvil',
    'oraculo.desviacion': 'Desviación',
    'oraculo.fuentes': 'Fuentes',
    'fuente.chainlink': 'Chainlink (Arbitrum)',
    'fuente.manual': 'Precio manual (demo)',
    'mk.demo': 'Demo · precio manual',
    'mk.keeper': 'Keeper de liquidaciones',
    'mk.demoNota': 'Mercado de demostración: token de prueba con un precio que fijamos a mano para enseñar en vivo las subastas holandesas y el keeper. Sin grifo.',
    'fuente.segunda': 'SODAX',
    'fuente.pyth': 'Pyth en Arc',
    'oraculo.sinPrecio': 'sin precio',
    'oraculo.hace': 'hace {t}',
    'oraculo.viejo': 'viejo',
    'ev.ultimos': 'Últimos eventos del oráculo',
    'mercado.uso': 'Uso',
    'mercado.lltv': 'LTV de liquidación (LLTV)',
    'mercado.bonus': 'Bonificación máxima',
    'ev.subastada': '{m}: subasta tras una caída brusca; el ganador aceptó un {b} de bonificación (Morpho paga {max}). Volvieron {dev} {gar} al prestatario.',
    'ev.preliq': '{m}: subasta de pre-liquidación; devueltos {rep} {pre} con un {b} de bonificación (máximo {max}).',
    'ev.abierta': '{m}: se abrió una subasta de pre-liquidación (la posición entró en la franja de aviso).',
    'ev.cerrada': '{m}: subasta cerrada, la posición vuelve a estar sana.',
    'ev.iniciado': 'Oráculo iniciado a {p}.',
    'ev.actualizado': 'Precio {p}, media móvil {e}.',
    'ev.frenoPuesto': 'Freno puesto: el precio {p} se separa un {d} de la media {e}.',
    'ev.frenoQuitado': 'Freno quitado a {p}.',
    'ev.frenoConfirmado': 'Fin de la ventana del freno: se acepta el precio nuevo, {p}.',
    'ev.multiplicador': 'El guardián ajustó las acciones por token a {m} (precio {p}).',
    'ev.movimiento': 'El guardián aceptó un movimiento real hasta {p}.',
    'ev.cierre': 'Cierre de emergencia: {on}.',
    'ev.on': 'activado',
    'ev.off': 'desactivado',
    'app.usdc': '{h} USDC (también paga las comisiones)',
    'app.sinUsdc': 'Necesitas USDC de testnet: en Arc paga las comisiones de la red, y es lo que pides y devuelves.',
    'app.grifoUsdc': 'Conseguir USDC de testnet (grifo de Circle)',
    'app.elegirWallet': 'Elige tu wallet:',
    'app.sinWallet': 'No hay ninguna wallet en este navegador. Conecta la app de tu wallet con WalletConnect y sigue en esta página, o abre la página dentro de la app.',
    'app.abrirMetamask': 'Abrir en el navegador de MetaMask',
    'app.redMal': 'Tu wallet está en otra red. Cambia a Arc testnet para seguir.',
    'app.cambiarRed': 'Cambiar a Arc testnet',
    'op.simulando': 'Comprobándolo con la red: {q}',
    'err.revertida': 'la red la ha rechazado.',
    'mk.verCodigo': 'Código verificado (Sourcify)',
    'grifo.usdc': 'Grifo de Circle',
    'grifo.usdcNota': 'El USDC sale del grifo oficial de Circle; las acciones, del nuestro.',
    'pie.codigo': 'Código verificado',
    'app.walletConnect': 'WalletConnect (app del móvil o QR)',
    'app.conectarMovil': 'Conectar la app de tu wallet (MetaMask…)',
    'op.abrirWallet': 'Abrir {w} para confirmar',
    'op.laWallet': 'tu wallet',
    'v.cerrarAviso': 'Cerrar',
  },
};

let idioma = 'en';
try {
  if (localStorage.getItem('h10x.lang') === 'es') idioma = 'es';
} catch {
  /* sin almacenamiento: inglés */
}
const locale = () => (idioma === 'es' ? 'es-ES' : 'en-US');

function t(clave, vars) {
  let s = (T[idioma] && T[idioma][clave]) || T.en[clave] || clave;
  if (vars) for (const [k, v] of Object.entries(vars)) s = s.split(`{${k}}`).join(String(v));
  return s;
}

/* FORMATO */

const nf = (d) => new Intl.NumberFormat(locale(), { minimumFractionDigits: d, maximumFractionDigits: d });
const nfMax = (d) => new Intl.NumberFormat(locale(), { maximumFractionDigits: d });
const usd = (p18) => `$${nf(2).format(Number(p18 / 10n ** 14n) / 1e4)}`;
const pctNum = (n) => (idioma === 'es' ? `${nf(2).format(n)} %` : `${nf(2).format(n)}%`);
const pctWad = (wad) => pctNum(Number(wad / 10n ** 12n) / 1e4);
/** Cantidad en unidades mínimas → texto con hasta `d` decimales. */
const cant = (v, decimales, d = 4) => nfMax(d).format(Number(v) / 10 ** decimales);
const hora = (seg) => new Date(Number(seg) * 1000).toLocaleTimeString(locale(), { hour: '2-digit', minute: '2-digit' });
const fechaHora = (seg) => new Date(Number(seg) * 1000).toLocaleString(locale(), { dateStyle: 'medium', timeStyle: 'short' });
function duracion(seg) {
  const s = Math.max(0, Math.round(seg));
  if (s < 90) return idioma === 'es' ? `${s} s` : `${s}s`;
  const m = Math.round(s / 60);
  if (m < 90) return `${m} min`;
  const h = Math.round(m / 60);
  if (h < 48) return idioma === 'es' ? `${h} h` : `${h}h`;
  const dias = Math.round(h / 24);
  return idioma === 'es' ? `${dias} días` : `${dias} days`;
}
/** Texto con decimales (acepta coma o punto) → unidades mínimas; null si no es válido. */
function aUnidades(texto, decimales) {
  const s = String(texto || '').trim().replace(/\s/g, '').replace(',', '.');
  if (!/^\d+(\.\d+)?$/.test(s)) return null;
  const [ent, dec = ''] = s.split('.');
  if (dec.length > decimales) return null;
  const v = BigInt(ent) * 10n ** BigInt(decimales) + BigInt((dec + '0'.repeat(decimales)).slice(0, decimales) || '0');
  return v > 0n ? v : null;
}
/** Unidades mínimas → texto para un campo (con punto, sin separadores de miles). */
function aTexto(v, decimales) {
  const neg = v < 0n;
  const a = neg ? -v : v;
  const ent = a / 10n ** BigInt(decimales);
  const dec = (a % 10n ** BigInt(decimales)).toString().padStart(decimales, '0').replace(/0+$/, '');
  return `${neg ? '-' : ''}${ent}${dec ? `.${dec}` : ''}`;
}

/* LECTURA DE LA RED */

let activos = 0;
const cola = [];
async function limitar(fn) {
  if (activos >= MAX_PARALELO) await new Promise((r) => cola.push(r));
  activos++;
  try {
    return await fn();
  } finally {
    activos--;
    const sig = cola.shift();
    if (sig) sig();
  }
}

function palabras(hex) {
  const h = (hex || '').replace(/^0x/, '');
  const out = [];
  for (let i = 0; i + 64 <= h.length; i += 64) out.push(BigInt(`0x${h.slice(i, i + 64)}`));
  return out;
}
const palabraHex = (v) => BigInt(v).toString(16).padStart(64, '0');
const dirPalabra = (d) => d.replace(/^0x/, '').toLowerCase().padStart(64, '0');

let idRpc = 0;
async function rpc(method, params) {
  return limitar(async () => {
    const r = await fetch(CFG.rpc, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: ++idRpc, method, params }),
    });
    if (!r.ok) throw new Error(`rpc ${r.status}`);
    const j = await r.json();
    if (j.error) {
      const e = new Error(j.error.message || 'rpc');
      e.datos = typeof j.error.data === 'string' ? j.error.data : j.error.data?.data;
      e.codigo = j.error.code;
      throw e;
    }
    return j.result;
  });
}

/** Varias peticiones en un lote JSON-RPC (una sola petición HTTP). Si el RPC no acepta lotes, una a una. Devuelve los
 * resultados en orden, con null donde hubo error. */
let sinLotes = false;
async function rpcVarias(lista) {
  if (!lista.length) return [];
  if (!sinLotes) {
    const r = await limitar(() =>
      fetch(CFG.rpc, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(lista.map(([method, params], i) => ({ jsonrpc: '2.0', id: i + 1, method, params }))),
      }),
    );
    if (r.status === 429) throw new Error('rpc 429');
    const j = r.ok ? await r.json().catch(() => null) : null;
    if (Array.isArray(j)) {
      const porId = new Map(j.map((x) => [x.id, x]));
      return lista.map((_, i) => {
        const x = porId.get(i + 1);
        return x && !x.error ? x.result : null;
      });
    }
    sinLotes = true;
  }
  return Promise.all(lista.map(([m, p]) => rpc(m, p).catch(() => null)));
}

/** Como rpcVarias, pero repite una vez, una a una, las que fallen dentro del lote (el RPC público limita peticiones y
 * a veces rechaza alguna suelta). */
async function rpcVariasSeguras(lista) {
  const res = await rpcVarias(lista);
  const fallidas = res.map((r, i) => (r === null ? i : -1)).filter((i) => i >= 0);
  if (fallidas.length && fallidas.length < lista.length) {
    await new Promise((r) => setTimeout(r, 400));
    const otra = await Promise.all(fallidas.map((i) => rpc(lista[i][0], lista[i][1]).catch(() => null)));
    fallidas.forEach((i, k) => {
      res[i] = otra[k];
    });
  }
  return res;
}

/** eth_call; null si revierte. */
async function llamar(to, data) {
  try {
    return await rpc('eth_call', [{ to, data }, 'latest']);
  } catch (e) {
    if (e.codigo === 3 || /revert/i.test(e.message)) return null;
    throw e;
  }
}
const entero = (hex) => (typeof hex === 'string' && hex.length > 2 ? BigInt(hex) : null);
const consultaSaldo = (token, cuenta) => ['eth_call', [{ to: token, data: SEL.balanceOf + dirPalabra(cuenta) }, 'latest']];

/* REGISTROS (eventos): eth_getLogs sobre los últimos bloques. Arc hace un bloque cada medio segundo, más o menos. */

const VENTANA_ORACULOS = 5_000; // unos 40 minutos: los últimos eventos de cada oráculo
const VENTANA_SUBASTAS = 200_000; // más o menos un día: las subastas son raras
/** Rango máximo que acepta el RPC en eth_getLogs (se reduce solo si lo pide). */
let rangoMaximo = VENTANA_SUBASTAS;
async function leerLogs(direcciones, ventana) {
  const ultimo = Number(BigInt(await rpc('eth_blockNumber', [])));
  for (let intento = 0; intento < 6; intento++) {
    const rango = Math.min(ventana, rangoMaximo);
    try {
      return await rpc('eth_getLogs', [{ address: direcciones, fromBlock: `0x${Math.max(0, ultimo - rango).toString(16)}`, toBlock: `0x${ultimo.toString(16)}` }]);
    } catch (e) {
      if (rangoMaximo > 1_000 && /range|limit|too many|exceed|large|block/i.test(e.message)) {
        rangoMaximo = Math.floor(rangoMaximo / 4);
        continue;
      }
      throw e;
    }
  }
  return [];
}
/** Hora de cada registro: la que trae el RPC (blockTimestamp) o la de su bloque. */
async function ponerHoras(logs) {
  const sin = [...new Set(logs.filter((l) => !l.blockTimestamp).map((l) => l.blockNumber))];
  const res = await rpcVarias(sin.map((b) => ['eth_getBlockByNumber', [b, false]]));
  const horas = new Map(sin.map((b, i) => [b, res[i]?.timestamp ? Number(BigInt(res[i].timestamp)) : 0]));
  for (const l of logs) l.ts = l.blockTimestamp ? Number(BigInt(l.blockTimestamp)) : horas.get(l.blockNumber) ?? 0;
  return logs;
}


/** ABI de una lista dinámica (longitud y palabras). */
const listaAbi = (palabrasHex) => palabraHex(palabrasHex.length) + palabrasHex.join('');
/** Lista uint256[] devuelta por la Lente (desplazamiento, longitud y valores). */
function listaDe(hex) {
  const w = palabras(hex);
  if (w.length < 2) return null;
  const n = Number(w[1]);
  return w.length >= 2 + n ? w.slice(2, 2 + n) : null;
}

/** Lente.mercados(morpho, ids): Morpho, interés y H10X Oracle de todos los mercados en una llamada. */
async function leerLente() {
  const ids = CFG.mercados.map((m) => dirPalabra(m.id));
  const datos = SEL.lenteMercados + dirPalabra(CFG.morpho.evm) + palabraHex(64) + listaAbi(ids);
  const d = listaDe(await llamar(CFG.lente.evm, datos));
  if (!d || d.length !== CFG.mercados.length * CAMPOS.mercado) throw new Error('lente');
  const oraculos = new Map();
  const mercados = new Map();
  CFG.mercados.forEach((m, k) => {
    const o = k * CAMPOS.mercado;
    const x = (i) => d[o + i];
    mercados.set(m.valor, { depositado: x(0), partesDepositadas: x(1), prestado: x(2), partesPrestadas: x(3), comision: x(5), tasa: x(4) > 0n ? x(6) : null });
    if (x(7) !== 1n) return; // el oráculo no responde: el mercado se ve cerrado
    oraculos.set(m.valor, {
      precio: x(8),
      lectura: Number(x(9)),
      desviacion: x(10),
      frenoHasta: x(11),
      ema: x(12),
      multiplicador: x(13) || WAD,
      cerradoPorGuardian: x(14) !== 0n,
      exclusiva: x(16) !== 0n ? { inicio: x(15), fin: x(16) } : null,
      umbral: x(17),
      maxConfirmable: x(18),
      maxEdad: Number(x(19)),
      fuentes: (m.fuentes?.length ? m.fuentes.map((f) => f.tipo) : FUENTES).slice(0, Math.min(Number(x(20)), 3)).map((tipo, i) => ({ tipo, precio: x(21 + 2 * i), fecha: Number(x(22 + 2 * i)) })),
    });
  });
  return { oraculos, mercados };
}

/** Lente.posiciones(morpho, cuenta, ids, preliqs): por mercado, participaciones, garantía y protección activada. */
async function leerPosiciones(evm, lista) {
  if (!lista.length) return [];
  const n = lista.length;
  const ids = lista.map((x) => dirPalabra(x.id));
  const preliqs = lista.map((x) => dirPalabra(x.preliq || '0x0'));
  const datos = SEL.lentePosiciones + dirPalabra(CFG.morpho.evm) + dirPalabra(evm) + palabraHex(128) + palabraHex(128 + 32 * (n + 1)) + listaAbi(ids) + listaAbi(preliqs);
  const d = listaDe(await llamar(CFG.lente.evm, datos));
  if (!d || d.length !== n * CAMPOS.posicion) throw new Error('posiciones');
  return lista.map((_, k) => ({ depositoPartes: d[k * 4], partes: d[k * 4 + 1], garantia: d[k * 4 + 2], autorizado: d[k * 4 + 3] === 1n }));
}

/** Lente.grifo(grifo, cuenta, tokens): por token, cuándo puede volver a pedir y lo que le queda al grifo. */
async function leerGrifo(evm) {
  const n = TOKENS_GRIFO.length;
  const datos = SEL.lenteGrifo + dirPalabra(CFG.grifo.evm) + dirPalabra(evm) + palabraHex(96) + listaAbi(TOKENS_GRIFO.map((x) => dirPalabra(x.evm)));
  const d = listaDe(await llamar(CFG.lente.evm, datos));
  if (!d || d.length !== n * CAMPOS.grifo) throw new Error('grifo');
  return new Map(TOKENS_GRIFO.map((x, k) => [x.id, { siguiente: Number(d[k * 2]), fondos: d[k * 2 + 1] }]));
}

/** Estado del oráculo para la interfaz. */
function estadoOraculo(d, ahora) {
  if (!d) return { clase: 'cerrado', clave: 'estado.cerrado', abierto: false };
  if (d.cerradoPorGuardian) return { clase: 'alerta', clave: 'estado.guardian', abierto: false };
  if (d.lectura === 1) return { clase: 'cerrado', clave: d.ema === 0n ? 'estado.sinIniciar' : 'estado.cerrado', abierto: false };
  if (d.lectura === 2) return { clase: 'frenado', clave: 'estado.desacuerdo', abierto: false };
  if (d.ema === 0n) return { clase: 'cerrado', clave: 'estado.sinIniciar', abierto: false };
  if (d.umbral > 0n && d.desviacion > d.umbral) {
    if (d.frenoHasta === 0n) return { clase: 'frenado', clave: 'estado.pendiente', abierto: false };
    if (ahora < Number(d.frenoHasta)) return { clase: 'frenado', clave: 'estado.frenado', vars: { h: hora(d.frenoHasta) }, abierto: false };
    if (d.desviacion > d.maxConfirmable) return { clase: 'alerta', clave: 'estado.evento', abierto: false };
    if (d.exclusiva && ahora < Number(d.exclusiva.fin)) {
      return { clase: 'exclusiva', clave: 'estado.exclusiva', vars: { h: hora(d.exclusiva.fin) }, abierto: false };
    }
  }
  return { clase: 'abierto', clave: 'estado.abierto', abierto: true };
}

/** LIF de Morpho: min(1,15; 1 / (1 − 0,3 · (1 − LLTV))), en %. */
function lifPct(lltv) {
  const l = Number(lltv) / 1e18;
  return (Math.min(1.15, 1 / (1 - 0.3 * (1 - l))) - 1) * 100;
}

/** Deuda en activos a partir de participaciones, redondeando hacia arriba como Morpho (SharesMathLib). */
/** Lo que vale lo prestado (participaciones de depósito de Morpho, redondeando hacia abajo, como withdraw). */
function prestadoDe(partes, mercado) {
  if (!partes || !mercado) return 0n;
  return (partes * (mercado.depositado + 1n)) / ((mercado.partesDepositadas ?? 0n) + 1_000_000n);
}

function deudaDe(partes, mercado) {
  if (!partes || !mercado) return 0n;
  const num = partes * (mercado.prestado + 1n);
  const den = mercado.partesPrestadas + 1_000_000n;
  return (num + den - 1n) / den;
}

/* ESTADO */

const est = {
  puente: { modo: 'traer', cadena: 4, siguiendo: null },
  euro: null,
  hora: 0,
  error: false,
  oraculos: new Map(),
  mercados: new Map(),
  sodax: new Map(),
  eventos: [],
  eventosOraculo: new Map(),
  eventosLeidos: false,
  usuario: null,
  cartera: null,
  /** Mercados (v0.7): búsqueda, categoría (sector), grupo de riesgo, filtros abiertos y tarjetas con detalles. */
  filtro: { texto: '', sector: 'todas', grupo: 'todos' },
  filtrosAbiertos: false,
  detalles: new Set(),
  /** Garantía de cada token en Morpho (dirección del token → unidades): balanceOf(Morpho) de cada token. */
  garantias: new Map(),
  eligiendo: false,
  conectando: false,
  operando: false,
  op: null,
  ventana: null,
  campos: {},
};

const nombreMercado = (id) => {
  const m = CFG.mercados.find((x) => x.id.toLowerCase() === id.toLowerCase());
  return m ? `${m.garantia.simbolo}/${m.prestamo.simbolo}` : CFG.historico.mercados[id.toLowerCase()] || id.slice(0, 10);
};

/* PRECIO ORIENTATIVO DE SODAX (solo con el mercado cerrado; no mueve el oráculo) */

const SODAX = 'https://api.sodax.com';
const SODAX_MAX_EDAD = 1800;

function decimalA18(texto) {
  const s = String(texto).trim();
  if (!/^\d+(\.\d+)?$/.test(s)) return 0n;
  const [ent, dec = ''] = s.split('.');
  return BigInt(ent) * WAD + BigInt((dec + '0'.repeat(18)).slice(0, 18));
}

async function leerSodax(simbolo) {
  const ahora = Math.floor(Date.now() / 1000);
  const url = `${SODAX}/v1/be/oracle/candles?symbol=${encodeURIComponent(simbolo)}&interval=1m&from=${ahora - SODAX_MAX_EDAD}&to=${ahora + 60}`;
  const r = await fetch(url, { signal: AbortSignal.timeout(10_000) });
  if (!r.ok) return null;
  const j = await r.json();
  const velas = (Array.isArray(j?.candles) ? j.candles : []).filter((v) => Number.isFinite(v?.timestamp) && decimalA18(v.close) > 0n);
  if (!velas.length) return null;
  const u = velas.reduce((a, b) => (b.timestamp > a.timestamp ? b : a));
  if (ahora - u.timestamp > SODAX_MAX_EDAD) return null;
  return { precio: decimalA18(u.close), ts: u.timestamp };
}

/** Pide a SODAX el precio del mercado abierto en la ventana, si está cerrado. Si falla (red, CORS, sin velas), el aviso no
 * se enseña. Solo ese mercado: con 11, pedirlos todos cada minuto desde cada navegador sería tráfico de más. */
async function actualizarSodax() {
  const m = est.ventana && CFG.mercados.find((x) => x.valor === est.ventana.valor);
  const nuevos = new Map();
  if (m) {
    const e = estadoOraculo(est.oraculos.get(m.valor), Date.now() / 1000);
    if (e.clave === 'estado.cerrado' || e.clave === 'estado.sinIniciar') {
      const sx = await leerSodax(m.accion).catch(() => null);
      if (sx) nuevos.set(m.valor, sx);
    }
  }
  const cambia = nuevos.size !== est.sodax.size || [...nuevos].some(([k, v]) => est.sodax.get(k)?.ts !== v.ts);
  est.sodax = nuevos;
  if (cambia) pintarAvisoSodax();
}

/** Garantía depositada en cada mercado: el saldo de Morpho en cada token (un lote JSON-RPC). */
async function leerGarantias() {
  const res = await rpcVariasSeguras(CFG.mercados.map((m) => consultaSaldo(m.garantia.evm, CFG.morpho.evm)));
  // Lo que no se haya podido leer esta vez se queda con lo último leído.
  const out = new Map(est.garantias);
  CFG.mercados.forEach((m, i) => {
    const v = entero(res[i]);
    if (v !== null) out.set(m.garantia.id, v);
  });
  return out;
}

let vueltaGlobal = 0;
async function actualizarGlobal() {
  try {
    const [{ oraculos, mercados }, garantias, euro] = await Promise.all([
      leerLente(),
      leerGarantias().catch(() => null),
      CFG.euro ? llamar(CFG.euro.evm, SEL.leerFuente).catch(() => null) : null,
    ]);
    if (euro && euro.length >= 130) {
      const v = BigInt(euro.slice(0, 66));
      if (v > 0n) est.euro = v;
    }
    est.oraculos = oraculos;
    est.mercados = mercados;
    if (garantias) est.garantias = garantias;
    est.error = false;
    est.hora = Date.now() / 1000;
  } catch {
    est.error = true;
  }
  pintar();
  actualizarSodax();
  if (vueltaGlobal++ % EVENTOS_CADA === 0) actualizarEventos();
}

const TOPICOS_SUBASTA = () => [TOPIC.subastada, TOPIC.bonusAplicado, TOPIC.subastaAbierta, TOPIC.subastaCerrada, TOPIC.preLiquidate];

/** Eventos de los oráculos y subastas recientes (eth_getLogs). */
async function actualizarEventos() {
  try {
    // Oráculos: los 3 últimos eventos conocidos de cada uno en la ventana.
    const logsO = await leerLogs(CFG.mercados.map((m) => m.oraculo.evm), VENTANA_ORACULOS);
    const porOraculo = new Map(CFG.mercados.map((m) => [m.oraculo.evm, []]));
    for (const l of [...logsO].reverse()) {
      const lista = porOraculo.get(String(l.address).toLowerCase());
      if (lista && lista.length < 3 && textoEventoOraculo(l)) lista.push(l);
    }
    // Subastas: el LiquidadorSubasta y las pre-liquidaciones de los 11 mercados.
    const preliqs = CFG.mercados.map((m) => ({ evm: m.preliq.evm, nombre: `${m.garantia.simbolo}/${m.prestamo.simbolo}`, prestamo: m.prestamo, bonusMaxPct: 5 }));
    const logsS = await leerLogs([CFG.liquidador.evm, ...preliqs.map((p) => p.evm)], VENTANA_SUBASTAS);
    const recientes = logsS.filter((l) => TOPICOS_SUBASTA().includes(l.topics?.[0])).slice(-40);
    const elegidosO = [...porOraculo.values()].flat();
    await ponerHoras([...elegidosO, ...recientes]);
    CFG.mercados.forEach((m) => est.eventosOraculo.set(m.valor, porOraculo.get(m.oraculo.evm)));
    const de = (dir) => recientes.filter((l) => String(l.address).toLowerCase() === dir);
    est.eventos = [...eventosLiquidador(de(CFG.liquidador.evm)), ...preliqs.flatMap((p) => eventosPreliq(p, de(p.evm)))].sort((a, b) => b.ts - a.ts);
    est.eventosLeidos = true;
  } catch {
    /* se reintenta en la siguiente vuelta de eventos */
  }
  pintarOraculos();
  pintarSubastas();
}

function eventosLiquidador(logs) {
  const out = [];
  for (const l of logs) {
    if (l.topics[0] !== TOPIC.subastada) continue;
    const w = palabras(l.data);
    const idMercado = l.topics[1];
    const m = [...CFG.mercados, ...(CFG.retirados || [])].find((x) => x.id.toLowerCase() === idMercado.toLowerCase());
    const lltv = m ? m.lltv : 500000000000000000n;
    const gar = m ? m.garantia : { simbolo: '?', decimales: 8 };
    out.push({
      ts: l.ts,
      tx: l.transactionHash,
      texto: () => t('ev.subastada', { m: nombreMercado(idMercado), b: pctWad(w[0]), max: pctNum(lifPct(lltv)), dev: cant(w[4], gar.decimales), gar: gar.simbolo }),
    });
  }
  return out;
}

function eventosPreliq(p, logs) {
  const out = [];
  const repagos = new Map();
  for (const l of logs) if (l.topics[0] === TOPIC.preLiquidate) repagos.set(l.transactionHash, palabras(l.data)[0]);
  for (const l of logs) {
    const t0 = l.topics[0];
    const base = { ts: l.ts, tx: l.transactionHash };
    if (t0 === TOPIC.bonusAplicado) {
      const preLif = palabras(l.data)[0];
      const rep = repagos.get(l.transactionHash) ?? 0n;
      out.push({ ...base, texto: () => t('ev.preliq', { m: p.nombre, rep: cant(rep, p.prestamo.decimales, 2), pre: p.prestamo.simbolo, b: pctWad(preLif - WAD), max: pctNum(p.bonusMaxPct) }) });
    } else if (t0 === TOPIC.subastaAbierta) {
      out.push({ ...base, texto: () => t('ev.abierta', { m: p.nombre }) });
    } else if (t0 === TOPIC.subastaCerrada) {
      out.push({ ...base, texto: () => t('ev.cerrada', { m: p.nombre }) });
    }
  }
  return out;
}

function textoEventoOraculo(l) {
  const w = palabras(l.data);
  switch (l.topics[0]) {
    case TOPIC.iniciado:
      return t('ev.iniciado', { p: usd(w[0]) });
    case TOPIC.actualizado:
      return t('ev.actualizado', { p: usd(w[0]), e: usd(w[1]) });
    case TOPIC.frenoPuesto:
      return t('ev.frenoPuesto', { p: usd(w[0]), e: usd(w[1]), d: pctWad(w[2]) });
    case TOPIC.frenoQuitado:
      return w[1] === 1n ? t('ev.frenoConfirmado', { p: usd(w[0]) }) : t('ev.frenoQuitado', { p: usd(w[0]) });
    case TOPIC.multiplicador:
      return t('ev.multiplicador', { m: nf(4).format(Number(w[0] / 10n ** 14n) / 1e4), p: usd(w[1]) });
    case TOPIC.movimiento:
      return t('ev.movimiento', { p: usd(w[0]) });
    case TOPIC.cierre:
      return t('ev.cierre', { on: w[0] === 1n ? t('ev.on') : t('ev.off') });
    default:
      return null;
  }
}

/* USUARIO */

const sinRepetir = (xs) => [...new Map(xs.map((x) => [x.evm.toLowerCase(), x])).values()];
const TOKENS = sinRepetir([CFG.prestamo, ...(CFG.eurc ? [CFG.eurc] : []), ...CFG.mercados.map((m) => m.garantia)]);
/** Lo que da nuestro grifo: las acciones de prueba. El USDC lo da el grifo de Circle. */
const TOKENS_GRIFO = sinRepetir(CFG.mercados.filter((m) => !m.demo && m.garantia.grifo > 0).map((m) => m.garantia));
/** v0.4: importes de EURC a dólares con el euro de la fuente del oráculo (0 si aún no hay precio del euro). */
const aUsd = (v, m) => (m.prestamo.euro ? (est.euro ? (v * est.euro) / WAD : 0n) : v);
const corta = (d) => `${d.slice(0, 6)}…${d.slice(-4)}`;

async function actualizarUsuario() {
  const evm = cartera.cuenta;
  if (!evm) {
    est.usuario = null;
    pintarApp();
    return;
  }
  try {
    const retirados = CFG.retirados || [];
    // Un lote con el USDC nativo (gas) y los saldos de los tokens; una llamada para las posiciones y otra para el grifo.
    const [res, todas, grifo] = await Promise.all([
      rpcVariasSeguras([['eth_getBalance', [evm, 'latest']], ...TOKENS.map((x) => consultaSaldo(x.evm, evm))]),
      leerPosiciones(evm, [...CFG.mercados.map((m) => ({ id: m.id, preliq: m.preliq.evm })), ...retirados.map((r) => ({ id: r.id }))]),
      leerGrifo(evm),
    ]);
    const previo = est.usuario?.evm === evm ? est.usuario : null;
    const gas = entero(res[0]) ?? previo?.gas ?? null;
    if (gas === null) throw new Error('saldo');
    // Un saldo que no se haya podido leer esta vez se queda con el último leído (no pasa a «—» ni a 0).
    const saldos = new Map(previo?.saldos ?? []);
    TOKENS.forEach((x, i) => {
      const v = entero(res[i + 1]);
      if (v !== null) saldos.set(x.id, v);
    });
    const pos = todas.slice(0, CFG.mercados.length);
    const posRet = todas.slice(CFG.mercados.length);
    const posiciones = new Map();
    const autorizado = new Map();
    CFG.mercados.forEach((m, k) => {
      posiciones.set(m.valor, { partes: pos[k].partes, garantia: pos[k].garantia, depositoPartes: pos[k].depositoPartes });
      autorizado.set(m.valor, pos[k].autorizado);
    });
    const enRetirados = [];
    retirados.forEach((r, k) => {
      if (posRet[k].garantia > 0n) enRetirados.push({ r, partes: posRet[k].partes, garantia: posRet[k].garantia });
    });
    // v0.4: protección automática (EscudoH10X) de cada mercado.
    const escudo = new Map(previo?.escudo ?? []);
    if (CFG.escudo) {
      const r = await rpcVariasSeguras(CFG.mercados.map((m) => ['eth_call', [{ to: CFG.escudo.evm, data: SEL.escudoEstado + dirPalabra(evm) + mpDe(m) }, 'latest']]));
      CFG.mercados.forEach((m, k) => {
        if (typeof r[k] !== 'string' || r[k].length < 2 + 7 * 64) return;
        const w = palabras(r[k]);
        escudo.set(m.valor, { presupuesto: w[0], umbral: w[1], objetivo: w[2], deuda: w[3], factor: w[4], conPrecio: w[5] === 1n, activable: w[6] === 1n });
      });
    }
    est.usuario = { id: corta(evm), evm, gas, saldos, grifo, posiciones, autorizado, enRetirados, escudo };
  } catch {
    /* se reintenta en el siguiente ciclo */
  }
  pintarApp(false);
}

/* WALLET (EIP-1193, descubiertas con EIP-6963) Y OPERACIONES */

const CADENA_HEX = `0x${CFG.chainId.toString(16)}`;
const CLAVE_CARTERA = 'h10x.arc.cartera';
/** Wallets que se anuncian (EIP-6963: una por extensión). Si no se anuncia ninguna, window.ethereum. */
const anunciadas = new Map();
let arrancado = false;
window.addEventListener('eip6963:announceProvider', (e) => {
  const d = e.detail;
  if (!d?.info?.uuid || typeof d.provider?.request !== 'function') return;
  anunciadas.set(d.info.uuid, d);
  if (arrancado && !est.usuario) pintarApp(false);
});
window.dispatchEvent(new Event('eip6963:requestProvider'));

/** WalletConnect: la app de la wallet en el móvil (o un QR en el ordenador). Su módulo se descarga al elegirlo. */
let proveedorWc = null;
async function crearWalletConnect() {
  if (!proveedorWc) {
    const m = await import('./cartera.js?v=4');
    proveedorWc = await m.crear({
      projectId: CFG.reownProjectId,
      chainId: CFG.chainId,
      rpc: CFG.rpc,
      nombre: 'H10X Lend on Arc (testnet)',
      descripcion: 'Borrow USDC against tokenized stocks on Arc. Testnet prototype.',
      url: location.origin,
      icono: `${location.origin}/favicon.svg`,
      otras: (CFG.cctp?.cadenas || []).map((c) => ({ chainId: c.chainId, rpc: c.rpc })),
    });
  }
  return proveedorWc;
}
const WALLETCONNECT = { id: 'walletconnect', nombre: 'WalletConnect', icono: null, crear: crearWalletConnect };

/** v0.4: cuenta con passkey (Face ID / huella) de Circle Modular Wallets, con gas patrocinado. */
let proveedorPasskey = null;
const cargarPasskey = () => import('./passkey.js?v=6');
async function crearPasskey(modo) {
  const m = await cargarPasskey();
  proveedorPasskey = await m.crear({
    clientKey: CFG.circle.clientKey,
    clientUrl: CFG.circle.clientUrl,
    chainId: CFG.chainId,
    modo,
    nombreUsuario: async () => `h10x-lend-${Math.random().toString(36).slice(2, 8)}`,
  });
  return proveedorPasskey;
}
const passkeys = () =>
  CFG.circle
    ? [
        { id: 'passkey', nombre: t('pk.crear'), icono: null, crear: () => crearPasskey('nueva'), passkey: true },
        { id: 'passkey', nombre: t('pk.entrar'), icono: null, crear: () => crearPasskey('entrar'), passkey: true },
      ]
    : [];

/** Wallets del navegador (EIP-6963 o window.ethereum), sin WalletConnect. */
function walletsNavegador() {
  const lista = [...anunciadas.values()].map((d) => ({ id: d.info.rdns || d.info.uuid, nombre: String(d.info.name || '').slice(0, 40), icono: d.info.icon, proveedor: d.provider }));
  if (!lista.length && typeof window.ethereum?.request === 'function') lista.push({ id: 'injected', nombre: t('app.otraWallet'), icono: null, proveedor: window.ethereum });
  return lista;
}
const wallets = () => [...passkeys(), ...walletsNavegador(), WALLETCONNECT];

const cartera = { proveedor: null, id: null, cuenta: null, chainId: null, oyentes: null };

function escuchar(p) {
  const cuentas = (lista) => {
    const c = lista?.[0]?.toLowerCase() || null;
    if (!c) return desconectar(true);
    if (c !== cartera.cuenta) {
      cartera.cuenta = c;
      est.ventana = null;
      est.op = null;
      actualizarUsuario();
    }
  };
  const cadena = (id) => {
    cartera.chainId = String(id).toLowerCase();
    pintarApp(false);
  };
  const fuera = () => desconectar(true);
  p.on?.('accountsChanged', cuentas);
  p.on?.('chainChanged', cadena);
  p.on?.('disconnect', fuera);
  cartera.oyentes = { p, cuentas, cadena, fuera };
}
function dejarDeEscuchar() {
  const o = cartera.oyentes;
  if (!o) return;
  o.p.removeListener?.('accountsChanged', o.cuentas);
  o.p.removeListener?.('chainChanged', o.cadena);
  o.p.removeListener?.('disconnect', o.fuera);
  cartera.oyentes = null;
}

function recordarConexion(id) {
  try {
    if (id) localStorage.setItem(CLAVE_CARTERA, id);
    else localStorage.removeItem(CLAVE_CARTERA);
  } catch {
    /* sin almacenamiento */
  }
}

/** Conecta con una wallet. silencioso: al volver a la página, sin ventana de la wallet (eth_accounts). */
async function conectarCon(w, silencioso = false) {
  est.conectando = !silencioso;
  est.eligiendo = false;
  if (!silencioso) est.op = null;
  pintarApp();
  try {
    const proveedor = w.proveedor || (await w.crear());
    const cuentas = await proveedor.request({ method: silencioso ? 'eth_accounts' : 'eth_requestAccounts' });
    if (!cuentas?.length) throw new Error(silencioso ? '' : t('op.rechazada'));
    dejarDeEscuchar();
    cartera.proveedor = proveedor;
    cartera.id = w.id;
    cartera.cuenta = String(cuentas[0]).toLowerCase();
    cartera.chainId = String(await proveedor.request({ method: 'eth_chainId' })).toLowerCase();
    escuchar(proveedor);
    recordarConexion(w.id);
    if (!silencioso && cartera.chainId !== CADENA_HEX) await cambiarRed().catch(() => undefined);
    await actualizarUsuario();
  } catch (e) {
    if (silencioso) recordarConexion(null);
    else est.op = { tipo: 'error', texto: t('op.error', { m: mensajeError(e) }) };
  }
  est.conectando = false;
  pintarApp();
}

/** Pide a la wallet que cambie a Arc testnet y, si no la conoce, que la añada. */
async function cambiarRed() {
  const p = cartera.proveedor;
  try {
    await p.request({ method: 'wallet_switchEthereumChain', params: [{ chainId: CADENA_HEX }] });
  } catch (e) {
    if (e?.code !== 4902 && !/unrecognized|not added|unknown chain|wallet_addEthereumChain/i.test(e?.message || '')) throw e;
    await p.request({
      method: 'wallet_addEthereumChain',
      params: [{ chainId: CADENA_HEX, chainName: CFG.red, nativeCurrency: { name: 'USDC', symbol: 'USDC', decimals: 18 }, rpcUrls: [CFG.rpc], blockExplorerUrls: [CFG.explorador] }],
    });
  }
  cartera.chainId = String(await p.request({ method: 'eth_chainId' })).toLowerCase();
}

async function cambiarRedBoton() {
  try {
    await cambiarRed();
  } catch (e) {
    est.op = { tipo: 'error', texto: t('op.error', { m: mensajeError(e) }) };
  }
  pintarApp();
}

function empezarConexion() {
  if (vista !== 'cartera') irA('cartera');
  const lista = wallets();
  // Sin wallet en el navegador (Safari o Chrome del móvil), directamente WalletConnect.
  if (lista.length === 1) return conectarCon(lista[0]);
  est.eligiendo = true;
  est.op = null;
  if (CFG.circle) cargarPasskey().catch(() => undefined);
  pintarApp();
}

async function desconectar(sinPedir = false) {
  if (!sinPedir) {
    try {
      await cartera.proveedor?.request({ method: 'wallet_revokePermissions', params: [{ eth_accounts: {} }] });
    } catch {
      /* no todas las wallets lo tienen */
    }
  }
  dejarDeEscuchar();
  Object.assign(cartera, { proveedor: null, id: null, cuenta: null, chainId: null });
  recordarConexion(null);
  est.usuario = null;
  est.ventana = null;
  est.op = null;
  pintarApp();
}

function mensajeError(e) {
  const texto = e instanceof Error || e?.message ? String(e.message) : String(e ?? '');
  if (e?.code === 4001 || /reject|denied|cancel/i.test(texto)) return t('op.rechazada');
  if (e?.code === 4100 || /must provide an? (permitted )?ethereum address|unauthorized/i.test(texto)) return t('err.cuentaWallet');
  return decodificarError(e?.datos || e?.data?.data || e?.data) || texto.slice(0, 160) || t('err.desconocido', { c: '?' });
}

function decodificarError(hex) {
  if (typeof hex !== 'string' || hex.length < 10) return null;
  const sel = hex.slice(0, 10).toLowerCase();
  if (ERRORES[sel]) return t(ERRORES[sel]);
  if (sel === '0x08c379a0') {
    try {
      const h = hex.slice(10);
      const len = Number(BigInt(`0x${h.slice(64, 128)}`));
      const bytes = h.slice(128, 128 + len * 2).match(/.{2}/g) || [];
      const s = new TextDecoder().decode(new Uint8Array(bytes.map((b) => parseInt(b, 16))));
      return ERRORES_MORPHO[s] ? t(ERRORES_MORPHO[s]) : s;
    } catch {
      return null;
    }
  }
  return null;
}

/** Prueba la transacción en seco (eth_call) antes de pedírsela a la wallet. null si pasaría; si no, el motivo. */
async function probarEnSeco(tx) {
  try {
    await rpc('eth_call', [tx, 'latest']);
    return null;
  } catch (e) {
    if (e.codigo === 3 || /revert/i.test(e.message)) return decodificarError(e.datos) || t('err.revertida');
    return null; // un fallo del RPC no es un rechazo: decide la wallet
  }
}

/** Espera el recibo de una transacción. Si revirtió, la repite en seco en el bloque anterior para leer el motivo. */
async function esperarTx(hash, tx) {
  const fin = Date.now() + 120_000;
  while (Date.now() < fin) {
    await new Promise((r) => setTimeout(r, 1500));
    const r = await rpc('eth_getTransactionReceipt', [hash]).catch(() => null);
    if (!r) continue;
    if (r.status === '0x1') return { ok: true };
    let motivo = null;
    try {
      await rpc('eth_call', [tx, `0x${(BigInt(r.blockNumber) - 1n).toString(16)}`]);
    } catch (e) {
      motivo = decodificarError(e.datos);
    }
    return { ok: false, motivo: motivo || t('err.revertida') };
  }
  return { ok: false, motivo: t('err.tiempo') };
}

class FalloOperacion extends Error {
  constructor(motivo, idTx) {
    super(motivo);
    this.idTx = idTx;
  }
}

/** Ejecuta una serie de transacciones ({ que, to, data }) con la wallet, una tras otra, y refresca al acabar. */
/** La cuenta que la wallet tiene ahora para esta web (con passkey y WalletConnect, la de la sesión). */
async function cuentaActual() {
  const prov = cartera.proveedor;
  if (!prov || prov.esPasskey || prov.esWalletConnect) return cartera.cuenta;
  let l = await prov.request({ method: 'eth_accounts' }).catch(() => []);
  if (!l?.length) l = await prov.request({ method: 'eth_requestAccounts' });
  return l?.[0] ? String(l[0]).toLowerCase() : cartera.cuenta;
}

/** MetaMask en el móvil a veces pierde el permiso de la web y rechaza la cuenta («must provide an Ethereum
 * address»): se vuelve a pedir el permiso para que el siguiente intento salga. */
function repararPermiso(e) {
  const prov = cartera.proveedor;
  if (!prov || prov.esPasskey || prov.esWalletConnect) return;
  if (e?.code !== 4100 && !/must provide an? (permitted )?ethereum address|unauthorized/i.test(String(e?.message ?? ''))) return;
  prov
    .request({ method: 'wallet_requestPermissions', params: [{ eth_accounts: {} }] })
    .catch(() => prov.request({ method: 'eth_requestAccounts' }))
    .catch(() => undefined);
}

async function operar(pasos, resumen) {
  if (est.operando) return;
  est.operando = true;
  let ultima = null;
  try {
    if (cartera.chainId !== CADENA_HEX) await cambiarRed();
    const ahora = await cuentaActual();
    if (ahora && ahora !== cartera.cuenta) {
      cartera.cuenta = ahora;
      actualizarUsuario();
      throw new Error(t('op.cuentaCambiada', { c: corta(ahora) }));
    }
    // v0.4: con passkey, todos los pasos van en una sola user operation (una confirmación, gas patrocinado).
    if (cartera.proveedor.enviarLote && pasos.length > 1) {
      const tx = { from: cartera.cuenta, to: pasos[0].to, data: pasos[0].data, value: '0x0' };
      est.op = { tipo: 'info', texto: t('op.simulando', { q: pasos[0].que }) };
      pintarApp();
      const fallo = await probarEnSeco(tx);
      if (fallo) throw new FalloOperacion(fallo, null);
      est.op = { tipo: 'info', texto: t('pk.confirmarLote', { q: resumen, n: pasos.length }) };
      pintarApp();
      const hash = await cartera.proveedor.enviarLote(pasos.map((p) => ({ to: p.to, data: p.data })));
      ultima = hash;
      const r = await esperarTx(hash, tx);
      if (!r.ok) throw new FalloOperacion(r.motivo, hash);
      pasos = [];
    }
    for (let i = 0; i < pasos.length; i++) {
      const p = pasos[i];
      const tx = { from: cartera.cuenta, to: p.to, data: p.data, value: '0x0' };
      est.op = { tipo: 'info', texto: t('op.simulando', { q: p.que }) };
      pintarApp();
      const fallo = await probarEnSeco(tx);
      if (fallo) throw new FalloOperacion(fallo, null);
      const abrir = cartera.proveedor.esWalletConnect ? cartera.proveedor.enlaceWallet?.() : null;
      const nombre = (cartera.proveedor.esWalletConnect && cartera.proveedor.nombreWallet?.()) || t('op.laWallet');
      est.op = { tipo: 'info', texto: t('op.confirmar', { q: p.que, i: i + 1, n: pasos.length }), abrir: abrir ? { url: abrir, texto: t('op.abrirWallet', { w: nombre }) } : null };
      pintarApp();
      const hash = await cartera.proveedor.request({ method: 'eth_sendTransaction', params: [tx] });
      ultima = hash;
      est.op = { tipo: 'info', texto: t('op.esperando', { q: p.que }) };
      pintarApp();
      const r = await esperarTx(hash, tx);
      if (!r.ok) throw new FalloOperacion(r.motivo, hash);
    }
    est.op = { tipo: 'ok', texto: t('op.hecho', { q: resumen }), idTx: ultima };
    est.campos = {};
    anotarActividad(resumen, ultima, true);
  } catch (e) {
    est.op = { tipo: 'error', texto: t('op.error', { m: e instanceof FalloOperacion ? e.message : mensajeError(e) }), idTx: e instanceof FalloOperacion ? e.idTx : null };
    if (e instanceof FalloOperacion && e.idTx) anotarActividad(resumen, e.idTx, false);
    else repararPermiso(e);
  }
  est.operando = false;
  pintarApp();
  await Promise.all([actualizarUsuario(), actualizarGlobal()]);
}

/** Error de validación antes de pedir nada a la wallet. */
function avisar(texto) {
  est.op = { tipo: 'error', texto };
  pintarApp();
}

const saldo = (token) => est.usuario?.saldos.get(token.id) ?? 0n;
const asociado = (token) => Boolean(est.usuario?.saldos.has(token.id));

/* Datos de las llamadas (ABI a mano: la tupla MarketParams es estática, cinco palabras). */
const mpPalabras = (prestamo, garantia, oraculo, lltv) => dirPalabra(prestamo) + dirPalabra(garantia) + dirPalabra(oraculo) + dirPalabra(CFG.irm) + palabraHex(lltv);
const mpDe = (m) => mpPalabras(m.prestamo.evm, m.garantia.evm, m.oraculo.evm, m.lltv);
const yo = () => dirPalabra(cartera.cuenta);
const BYTES_VACIOS = palabraHex(0);
const datosAprobar = (cantidad) => SEL.approve + dirPalabra(CFG.morpho.evm) + palabraHex(cantidad);
const datosRetirarGarantia = (mp, x) => SEL.withdrawCollateral + mp + palabraHex(x) + yo() + yo();

/** Estado de un token en el grifo: 'listo', 'espera' (con la hora) o 'vacio'. */
function estadoGrifo(token) {
  const g = est.usuario?.grifo?.get(token.id);
  if (!g) return { tipo: 'vacio' };
  if (g.siguiente > Date.now() / 1000) return { tipo: 'espera', hasta: g.siguiente };
  const cantidad = BigInt(token.grifo) * 10n ** BigInt(token.decimales);
  return g.fondos >= cantidad ? { tipo: 'listo' } : { tipo: 'vacio' };
}

/** Pide al grifo los tokens indicados (uno o varios). */
function pedirGrifo(tokens) {
  const lista = tokens.filter((x) => estadoGrifo(x).tipo === 'listo');
  if (!lista.length) return;
  const que = t('q.grifo', { r: lista.map((x) => `${nfMax(0).format(x.grifo)} ${x.simbolo}`).join(', ') });
  const data = lista.length === 1 ? SEL.pedir + dirPalabra(lista[0].evm) : SEL.pedirVarios + palabraHex(32) + listaAbi(lista.map((x) => dirPalabra(x.evm)));
  operar([{ que, to: CFG.grifo.evm, data }], que);
}

/** Números de la posición del usuario en un mercado, con el precio vigente (o el de referencia si está cerrado). */
function numeros(m) {
  const pos = est.usuario?.posiciones.get(m.valor) || { partes: 0n, garantia: 0n };
  const mercado = est.mercados.get(m.valor);
  const o = est.oraculos.get(m.valor);
  const estado = estadoOraculo(o, Date.now() / 1000);
  const precio = o && o.lectura === 0 && o.precio > 0n ? o.precio : o?.ema ?? 0n;
  const referencia = !(o && o.lectura === 0 && o.precio > 0n);
  const deuda = deudaDe(pos.partes, mercado);
  const valor = (pos.garantia * precio) / 10n ** 20n; // USDC (6 decimales): garantía de 8 y precio de 18
  const maxDeuda = (valor * m.lltv) / WAD;
  const recomendada = (valor * (m.preLltv - 20_000_000_000_000_000n)) / WAD; // 2 puntos por debajo de la franja de aviso
  const libre = mercado ? mercado.depositado - mercado.prestado : 0n;
  return {
    pos,
    deuda,
    prestado: prestadoDe(pos.depositoPartes, mercado),
    precio,
    referencia,
    estado,
    valor,
    ltv: valor > 0n ? Number((deuda * 1_000_000n) / valor) / 10_000 : 0,
    precioLiq: pos.garantia > 0n && deuda > 0n ? (deuda * 10n ** 20n * WAD) / (pos.garantia * m.lltv) : 0n,
    puedePedir: maxDeuda > deuda ? maxDeuda - deuda : 0n,
    recomendado: recomendada > deuda ? recomendada - deuda : 0n,
    libre,
  };
}

function leerCampo(clave, decimales) {
  return aUnidades(est.campos[clave], decimales);
}

function depositar(m) {
  const g = m.garantia;
  const x = leerCampo(`g-${m.valor}`, g.decimales);
  if (!x) return avisar(t('v.cantidad'));
  if (x > saldo(g)) return avisar(t('v.saldo', { s: g.simbolo }));
  const resumen = t('q.depositar', { x: cant(x, g.decimales), s: g.simbolo });
  operar(
    [
      { que: t('q.aprobar', { x: cant(x, g.decimales), s: g.simbolo }), to: g.evm, data: datosAprobar(x) },
      { que: resumen, to: CFG.morpho.evm, data: SEL.supplyCollateral + mpDe(m) + palabraHex(x) + yo() + palabraHex(32 * 8) + BYTES_VACIOS },
    ],
    resumen,
  );
}

function retirar(m) {
  const g = m.garantia;
  const x = leerCampo(`g-${m.valor}`, g.decimales);
  if (!x) return avisar(t('v.cantidad'));
  const n = numeros(m);
  if (x > n.pos.garantia) return avisar(t('v.garantiaMax', { x: cant(n.pos.garantia, g.decimales), s: g.simbolo }));
  if (n.deuda > 0n) {
    if (!n.estado.abierto) return avisar(t('v.cerrado', { e: t(n.estado.clave, n.estado.vars) }));
    // Garantía mínima para que la deuda quede al LLTV, con un 1 % de margen.
    const minima = n.precio > 0n ? (n.deuda * 10n ** 20n * WAD * 101n) / (n.precio * m.lltv * 100n) : n.pos.garantia;
    const maxRetiro = n.pos.garantia > minima ? n.pos.garantia - minima : 0n;
    if (x > maxRetiro) return avisar(t('v.garantiaMax', { x: cant(maxRetiro, g.decimales), s: g.simbolo }));
  }
  const que = t('q.retirar', { x: cant(x, g.decimales), s: g.simbolo });
  operar([{ que, to: CFG.morpho.evm, data: datosRetirarGarantia(mpDe(m), x) }], que);
}

function pedir(m) {
  const p = m.prestamo;
  const x = leerCampo(`p-${m.valor}`, p.decimales);
  if (!x) return avisar(t('v.cantidad'));
  const n = numeros(m);
  if (!n.estado.abierto) return avisar(t('v.cerrado', { e: t(n.estado.clave, n.estado.vars) }));
  if (x > n.puedePedir) return avisar(t('v.pedirMax', { x: cant(n.puedePedir, p.decimales, 2), s: p.simbolo }));
  if (x > n.libre) return avisar(t('v.liquidez', { x: cant(n.libre, p.decimales, 2), s: p.simbolo }));
  const que = t('q.pedir', { x: cant(x, p.decimales, 2), s: p.simbolo });
  operar([{ que, to: CFG.morpho.evm, data: SEL.borrow + mpDe(m) + palabraHex(x) + palabraHex(0) + yo() + yo() }], que);
}

function devolver(m, todo) {
  const p = m.prestamo;
  const n = numeros(m);
  if (n.deuda === 0n) return avisar(t('v.deudaMax', { x: '0', s: p.simbolo }));
  // repay(marketParams, assets, shares, onBehalf, data): cabecera de 9 palabras y luego los bytes vacíos.
  const datosDevolver = (assets, shares) => SEL.repay + mpDe(m) + palabraHex(assets) + palabraHex(shares) + yo() + palabraHex(32 * 9) + BYTES_VACIOS;
  let pasos;
  let resumen;
  if (todo) {
    // Por participaciones: Morpho cobra la deuda al momento, con el interés de los segundos que pasen. 0,5 % de margen.
    const autorizar = n.deuda + n.deuda / 200n + 10n;
    if (saldo(p) < n.deuda) return avisar(t('v.saldo', { s: p.simbolo }));
    const tope = autorizar > saldo(p) ? saldo(p) : autorizar;
    resumen = t('q.devolver', { x: cant(n.deuda, p.decimales, 2), s: p.simbolo });
    pasos = [
      { que: t('q.aprobar', { x: cant(tope, p.decimales, 2), s: p.simbolo }), to: p.evm, data: datosAprobar(tope) },
      { que: resumen, to: CFG.morpho.evm, data: datosDevolver(0n, n.pos.partes) },
    ];
  } else {
    const x = leerCampo(`p-${m.valor}`, p.decimales);
    if (!x) return avisar(t('v.cantidad'));
    if (x > n.deuda) return avisar(t('v.deudaMax', { x: cant(n.deuda, p.decimales, 2), s: p.simbolo }));
    if (x > saldo(p)) return avisar(t('v.saldo', { s: p.simbolo }));
    resumen = t('q.devolver', { x: cant(x, p.decimales, 2), s: p.simbolo });
    pasos = [
      { que: t('q.aprobar', { x: cant(x, p.decimales, 2), s: p.simbolo }), to: p.evm, data: datosAprobar(x) },
      { que: resumen, to: CFG.morpho.evm, data: datosDevolver(x, 0n) },
    ];
  }
  operar(pasos, resumen);
}

/** USDC que se puede prestar: en Arc el USDC paga el gas, así que se dejan 0,5 USDC (no con passkey: lo paga Circle). */
function maxPrestable(p) {
  const s = saldo(p);
  if (p.evm !== CFG.prestamo.evm || cartera.proveedor?.esPasskey) return s;
  return s > 500_000n ? s - 500_000n : 0n;
}

function prestarPoner(m) {
  const p = m.prestamo;
  const x = leerCampo(`s-${m.valor}`, p.decimales);
  if (!x) return avisar(t('v.cantidad'));
  if (x > maxPrestable(p)) return avisar(t('v.saldo', { s: p.simbolo }));
  const resumen = t('q.prestar', { x: cant(x, p.decimales, 2), s: p.simbolo });
  operar(
    [
      { que: t('q.aprobar', { x: cant(x, p.decimales, 2), s: p.simbolo }), to: p.evm, data: datosAprobar(x) },
      // supply(marketParams, assets, shares, onBehalf, data): cabecera de 9 palabras y luego los bytes vacíos.
      { que: resumen, to: CFG.morpho.evm, data: SEL.supply + mpDe(m) + palabraHex(x) + palabraHex(0) + yo() + palabraHex(32 * 9) + BYTES_VACIOS },
    ],
    resumen,
  );
}

function prestarQuitar(m, todo) {
  const p = m.prestamo;
  const n = numeros(m);
  const max = n.prestado < n.libre ? n.prestado : n.libre;
  if (n.prestado === 0n) return avisar(t('v.prestadoMax', { x: '0', s: p.simbolo }));
  let x;
  let data;
  if (todo) {
    // Todo, por participaciones (sin restos), si el mercado tiene liquidez libre para ello.
    if (n.prestado > n.libre) return avisar(t('v.prestadoMax', { x: cant(max, p.decimales, 2), s: p.simbolo }));
    x = n.prestado;
    data = SEL.withdraw + mpDe(m) + palabraHex(0) + palabraHex(n.pos.depositoPartes) + yo() + yo();
  } else {
    x = leerCampo(`s-${m.valor}`, p.decimales);
    if (!x) return avisar(t('v.cantidad'));
    if (x > max) return avisar(t('v.prestadoMax', { x: cant(max, p.decimales, 2), s: p.simbolo }));
    data = SEL.withdraw + mpDe(m) + palabraHex(x) + palabraHex(0) + yo() + yo();
  }
  const que = t('q.retirarPrestamo', { x: cant(x, p.decimales, 2), s: p.simbolo });
  operar([{ que, to: CFG.morpho.evm, data }], que);
}

/** Pestaña «Prestar»: poner o retirar USDC (o EURC) del lado del prestamista del mercado. */
function pintarPrestar(cuerpo, m, n, v) {
  const p = m.prestamo;
  const modo = est.ventana.modoPrestar || 'poner';
  cuerpo.append(el('p', 'sub', t('pr.texto', { s: p.simbolo })));
  const modos = el('div', 'segmentos');
  for (const k of ['poner', 'quitar']) {
    const b = el('button', modo === k ? 'activo' : '', t(`pr.${k}`));
    b.type = 'button';
    b.addEventListener('click', () => {
      est.ventana.modoPrestar = k;
      est.op = null;
      pintarApp();
    });
    modos.append(b);
  }
  cuerpo.append(modos);
  const poner = modo === 'poner';
  cuerpo.append(el('p', 'sub', poner ? t('pr.enWallet', { x: cant(saldo(p), p.decimales, 2), s: p.simbolo }) : t('pr.tuyo', { x: cant(n.prestado, p.decimales, 2), s: p.simbolo })));
  const clave = `s-${m.valor}`;
  const max = poner ? maxPrestable(p) : n.prestado < n.libre ? n.prestado : n.libre;
  const fila = el('div', 'campo-max');
  const i = campo(clave, `${t('app.cantidad')} (${p.simbolo})`);
  i.addEventListener('input', () => {
    if (est.op?.tipo === 'error' && !est.operando) {
      est.op = null;
      for (const a of v.querySelectorAll('.aviso.error')) a.remove();
    }
    resumenPrestar(m, modo, clave);
  });
  const bm = el('button', 'enlace-boton', t('app.max'));
  bm.type = 'button';
  bm.addEventListener('click', () => {
    est.campos[clave] = aTexto(max, p.decimales);
    i.value = est.campos[clave];
    resumenPrestar(m, modo, clave);
  });
  fila.append(i, bm);
  cuerpo.append(fila);
  const resumen = el('dl', 'resumen');
  resumen.id = 'resumen-op';
  cuerpo.append(el('h4', 'sub', t('v.resumen')), resumen);
  const acc = el('div', 'acciones');
  if (poner) acc.append(boton(t('pr.boton', { s: p.simbolo }), () => prestarPoner(m), { desactivado: maxPrestable(p) === 0n }));
  else {
    acc.append(boton(t('pr.botonQuitar', { s: p.simbolo }), () => prestarQuitar(m, false), { desactivado: n.prestado === 0n }));
    acc.append(boton(t('pr.botonTodo'), () => prestarQuitar(m, true), { clase: 'secundario', desactivado: n.prestado === 0n }));
  }
  cuerpo.append(acc);
  if (poner && p.evm === CFG.prestamo.evm && !cartera.proveedor?.esPasskey) cuerpo.append(el('p', 'sub', t('pr.gas')));
}

function resumenPrestar(m, modo, clave) {
  const dl = caja('resumen-op');
  if (!dl) return;
  vaciar(dl);
  const p = m.prestamo;
  const n = numeros(m);
  const d = est.mercados.get(m.valor);
  const x = aUnidades(est.campos[clave], p.decimales) || 0n;
  const signo = modo === 'poner' ? 1n : -1n;
  const tuyo = n.prestado + signo * x > 0n ? n.prestado + signo * x : 0n;
  const libre = n.libre + signo * x > 0n ? n.libre + signo * x : 0n;
  const depositado = (d?.depositado ?? 0n) + signo * x;
  const usoDespues = depositado > 0n ? Number(((d?.prestado ?? 0n) * 1_000_000n) / depositado) / 10_000 : 0;
  const cambio = (ahora, despues) => {
    const dd = el('dd');
    dd.append(el('span', null, ahora));
    if (x > 0n) dd.append(el('span', 'flecha', ' → '), el('span', null, despues));
    return dd;
  };
  dl.append(el('dt', null, t('pr.tuPrestamo')), cambio(`${cant(n.prestado, p.decimales, 2)} ${p.simbolo}`, `${cant(tuyo, p.decimales, 2)} ${p.simbolo}`));
  dl.append(el('dt', null, t('pr.uso')), cambio(pctNum(usoDe(d) * 100), pctNum(usoDespues)));
  dl.append(el('dt', null, t('pr.libre')), cambio(`${cant(n.libre, p.decimales, 2)} ${p.simbolo}`, `${cant(libre, p.decimales, 2)} ${p.simbolo}`));
  const apy = el('dd');
  apy.append(el('span', 'salud bien', pctNum(apyDeposito(d))));
  dl.append(el('dt', null, t('pr.apy')), apy);
}

function proteccion(m, activar) {
  operar([{ que: t('q.proteccion'), to: CFG.morpho.evm, data: SEL.setAuthorization + dirPalabra(m.preliq.evm) + palabraHex(activar ? 1 : 0) }], t('q.proteccion'));
}

/* PINTADO */

/* v0.4: ESCUDO (protección automática con EscudoH10X) */
const MAX_U256 = (1n << 256n) - 1n;
const datosAprobarA = (gastador, cantidad) => SEL.approve + dirPalabra(gastador) + palabraHex(cantidad);
const factorTexto = (w) => (w >= MAX_U256 / 2n ? '∞' : (Number(w / 10n ** 14n) / 1e4).toFixed(2));

function activarEscudo(m) {
  const p = m.prestamo;
  const x = leerCampo(`e-${m.valor}`, p.decimales);
  if (!x) return avisar(t('v.cantidad'));
  if (x > saldo(p)) return avisar(t('es.sinSaldo', { s: p.simbolo }));
  const u = leerCampo(`eu-${m.valor}`, 18);
  const o = leerCampo(`eo-${m.valor}`, 18);
  if (!u || !o || u < 1_020_000_000_000_000_000n || o <= u || o > 5n * WAD) return avisar(t('es.limites'));
  const que = t('es.que', { x: cant(x, p.decimales, 2), s: p.simbolo, m: nombreMercado(m.id) });
  operar(
    [
      { que: t('es.aprobar', { x: cant(x, p.decimales, 2), s: p.simbolo }), to: p.evm, data: datosAprobarA(CFG.escudo.evm, x) },
      { que, to: CFG.escudo.evm, data: SEL.escudoDepositar + mpDe(m) + palabraHex(x) + palabraHex(u) + palabraHex(o) },
    ],
    que,
  );
}

function retirarEscudo(m) {
  const que = t('es.retirarQue', { m: nombreMercado(m.id) });
  operar([{ que, to: CFG.escudo.evm, data: SEL.escudoRetirar + mpDe(m) + palabraHex(MAX_U256) }], que);
}

function pintarEscudo(cuerpo, m) {
  const p = m.prestamo;
  const e = est.usuario?.escudo.get(m.valor);
  const activo = e && e.presupuesto > 0n;
  const fila = el('div', 'cabecera');
  fila.append(el('strong', null, t('es.titulo')), el('span', `estado ${activo ? 'abierto' : 'cerrado'}`, activo ? t('app.activada') : t('app.desactivada')));
  cuerpo.append(fila, el('p', 'sub', t('es.texto')));
  if (activo) {
    const dl = el('dl', 'datos');
    filas(dl, [
      [t('es.presupuesto'), `${cant(e.presupuesto, p.decimales, 2)} ${p.simbolo}`],
      [t('es.umbral'), factorTexto(e.umbral)],
      [t('es.objetivo'), factorTexto(e.objetivo)],
      [t('es.factor'), e.deuda === 0n ? '∞' : e.conPrecio ? factorTexto(e.factor) : t('es.sinPrecio')],
    ]);
    cuerpo.append(dl);
  }
  est.campos[`eu-${m.valor}`] ??= '1.15';
  est.campos[`eo-${m.valor}`] ??= '1.40';
  cuerpo.append(el('p', 'sub', t('v.enWallet', { x: cant(saldo(p), p.decimales, 2), s: p.simbolo })));
  const f1 = el('div', 'campo-max');
  f1.append(campo(`e-${m.valor}`, `${activo ? t('es.anadir') : t('es.presupuesto')} (${p.simbolo})`));
  const f2 = el('div', 'dos-campos');
  f2.append(campo(`eu-${m.valor}`, t('es.umbral')), campo(`eo-${m.valor}`, t('es.objetivo')));
  cuerpo.append(f1, f2);
  const acc = el('div', 'acciones');
  acc.append(boton(activo ? t('es.anadirBoton') : t('es.activar'), () => activarEscudo(m), { desactivado: saldo(p) === 0n }));
  if (activo) acc.append(boton(t('es.retirar'), () => retirarEscudo(m), { clase: 'secundario' }));
  cuerpo.append(acc);
}

/* v0.4: CCTP (USDC entre cadenas, con el Forwarding Service de Circle: llega solo a la cadena de destino) */
const HOOK_FORWARD = '636374702d666f72776172640000000000000000000000000000000000000000';
const datosQuemar = (total, dominio, destinatario, token, maxFee) =>
  SEL.depositForBurnWithHook + palabraHex(total) + palabraHex(dominio) + dirPalabra(destinatario) + dirPalabra(token) + palabraHex(0) + palabraHex(maxFee) + palabraHex(1000) + palabraHex(32 * 8) + palabraHex(32) + HOOK_FORWARD;

/** Comisión máxima de CCTP rápido con reenvío: la de reenvío (media) + la mínima del protocolo (en puntos básicos). */
async function tarifaCctp(origen, destino, importe) {
  const r = await fetch(`${CFG.cctp.iris}/v2/burn/USDC/fees/${origen}/${destino}?forward=true`, { signal: AbortSignal.timeout(10_000) });
  if (!r.ok) throw new Error(`Circle Iris HTTP ${r.status}`);
  const j = await r.json();
  const f = (Array.isArray(j) ? j : j?.data || []).find((x) => Number(x.finalityThreshold) === 1000);
  if (!f?.forwardFee?.med) throw new Error(t('cc.sinReenvio'));
  const protocolo = (importe * BigInt(Math.round(Number(f.minimumFee || 0) * 100)) + 999_999n) / 1_000_000n;
  return BigInt(f.forwardFee.med) + protocolo;
}

async function rpcEn(c, method, params) {
  const r = await fetch(c.rpc, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }), signal: AbortSignal.timeout(15_000) });
  const j = await r.json();
  if (j.error) throw new Error(j.error.message);
  return j.result;
}

/** Espera a que Circle reenvíe el mensaje a la cadena de destino. Devuelve el hash allí, o null si tarda demasiado. */
async function esperarReenvio(dominio, hash) {
  for (let i = 0; i < 90; i++) {
    await new Promise((r) => setTimeout(r, 4000));
    try {
      const r = await fetch(`${CFG.cctp.iris}/v2/messages/${dominio}?transactionHash=${hash}`, { signal: AbortSignal.timeout(10_000) });
      if (r.ok) {
        const m = (await r.json())?.messages?.[0];
        if (m?.forwardTxHash) return m.forwardTxHash;
      }
    } catch {
      /* se reintenta */
    }
  }
  return null;
}

async function enviarDesdeArc() {
  const c = CFG.cctp.cadenas[est.puente.cadena];
  const importe = leerCampo('cctp', 6);
  if (!importe) return avisar(t('v.cantidad'));
  let fee;
  try {
    fee = await tarifaCctp(CFG.cctp.dominioArc, c.dominio, importe);
  } catch (e) {
    return avisar(t('cc.sinTarifa', { m: mensajeError(e) }));
  }
  const total = importe + fee;
  if (total > saldo(CFG.prestamo)) return avisar(t('es.sinSaldo', { s: 'USDC' }));
  const que = t('cc.enviarQue', { x: cant(importe, 6, 2), c: c.nombre });
  await operar(
    [
      { que: t('es.aprobar', { x: cant(total, 6, 2), s: 'USDC' }), to: CFG.prestamo.evm, data: datosAprobarA(CFG.cctp.tokenMessenger, total) },
      { que, to: CFG.cctp.tokenMessenger, data: datosQuemar(total, c.dominio, cartera.cuenta, CFG.prestamo.evm, fee) },
    ],
    que,
  );
  if (est.op?.tipo === 'ok' && est.op.idTx) seguirReenvio(CFG.cctp.dominioArc, est.op.idTx, c);
}

async function traerAArc() {
  const c = CFG.cctp.cadenas[est.puente.cadena];
  const importe = leerCampo('cctp', 6);
  if (!importe) return avisar(t('v.cantidad'));
  if (est.operando) return;
  est.operando = true;
  const prov = cartera.proveedor;
  const hex = `0x${c.chainId.toString(16)}`;
  try {
    const fee = await tarifaCctp(c.dominio, CFG.cctp.dominioArc, importe).catch((e) => {
      throw new Error(t('cc.sinTarifa', { m: mensajeError(e) }));
    });
    const total = importe + fee;
    const enOrigen = BigInt(await rpcEn(c, 'eth_call', [{ to: c.usdc, data: SEL.balanceOf + dirPalabra(cartera.cuenta) }, 'latest']));
    if (enOrigen < total) throw new Error(t('cc.sinSaldoOrigen', { x: cant(enOrigen, 6, 2), c: c.nombre, y: cant(total, 6, 2) }));
    if (!prov.esWalletConnect) {
      est.op = { tipo: 'info', texto: t('cc.cambiando', { c: c.nombre }) };
      pintarApp();
      try {
        await prov.request({ method: 'wallet_switchEthereumChain', params: [{ chainId: hex }] });
      } catch (e) {
        if (e?.code !== 4902) throw e;
        await prov.request({ method: 'wallet_addEthereumChain', params: [{ chainId: hex, chainName: c.nombre, nativeCurrency: { name: c.chainId === 43113 ? 'AVAX' : 'ETH', symbol: c.chainId === 43113 ? 'AVAX' : 'ETH', decimals: 18 }, rpcUrls: [c.rpc], blockExplorerUrls: [c.explorador] }] });
      }
    }
    const pasos = [
      { que: t('es.aprobar', { x: cant(total, 6, 2), s: `USDC (${c.nombre})` }), to: c.usdc, data: datosAprobarA(CFG.cctp.tokenMessenger, total) },
      { que: t('cc.traerQue', { x: cant(importe, 6, 2), c: c.nombre }), to: CFG.cctp.tokenMessenger, data: datosQuemar(total, CFG.cctp.dominioArc, cartera.cuenta, c.usdc, fee) },
    ];
    let hash = null;
    for (const [i, paso] of pasos.entries()) {
      const tx = { from: cartera.cuenta, to: paso.to, data: paso.data, value: '0x0' };
      est.op = { tipo: 'info', texto: t('op.confirmar', { q: paso.que, i: i + 1, n: pasos.length }) };
      pintarApp();
      hash = prov.esWalletConnect ? await prov.request({ method: 'h10x_enviarEn', params: [{ chainId: c.chainId, tx }] }) : await prov.request({ method: 'eth_sendTransaction', params: [tx] });
      est.op = { tipo: 'info', texto: t('op.esperando', { q: paso.que }) };
      pintarApp();
      let recibo = null;
      for (let k = 0; k < 90 && !recibo; k++) {
        await new Promise((r) => setTimeout(r, 2000));
        recibo = await rpcEn(c, 'eth_getTransactionReceipt', [hash]).catch(() => null);
      }
      if (!recibo) throw new Error(t('cc.sinRecibo', { c: c.nombre }));
      if (recibo.status !== '0x1') throw new Error(t('cc.fallo', { c: c.nombre }));
    }
    if (!prov.esWalletConnect) await cambiarRed().catch(() => undefined);
    est.op = { tipo: 'ok', texto: t('cc.enCamino', { c: c.nombre }) };
    anotarActividad(t('cc.traerQue', { x: cant(importe, 6, 2), c: c.nombre }), hash, true, c.explorador);
    seguirReenvio(c.dominio, hash, null);
  } catch (e) {
    est.op = { tipo: 'error', texto: t('op.error', { m: mensajeError(e) }) };
    if (!prov.esWalletConnect) await cambiarRed().catch(() => undefined);
  }
  est.operando = false;
  pintarApp();
}

async function seguirReenvio(dominio, hash, destino) {
  est.puente.siguiendo = { texto: t('cc.siguiendo'), url: null };
  pintarApp(false);
  const llegada = await esperarReenvio(dominio, hash);
  const exp = destino ? destino.explorador : CFG.explorador;
  est.puente.siguiendo = llegada ? { texto: t('cc.llegado', { c: destino ? destino.nombre : 'Arc' }), url: `${exp}/tx/${llegada}` } : { texto: t('cc.tarda'), url: null };
  pintarApp(false);
  actualizarUsuario();
}

function tarjetaPuente() {
  const art = el('article', 'tarjeta');
  const cab = el('div', 'cabecera');
  cab.append(el('h3', null, t('cc.titulo')), el('span', 'sub', 'Circle CCTP'));
  art.append(cab, el('p', 'sub', t('cc.texto')));
  const modos = el('div', 'segmentos');
  for (const k of ['traer', 'enviar']) {
    const b = el('button', est.puente.modo === k ? 'activo' : '', t(`cc.${k}`));
    b.type = 'button';
    b.addEventListener('click', () => {
      est.puente.modo = k;
      pintarApp();
    });
    modos.append(b);
  }
  art.append(modos);
  const sel = el('select', 'selector');
  CFG.cctp.cadenas.forEach((c, i) => {
    const o = el('option', null, c.nombre);
    o.value = String(i);
    if (i === est.puente.cadena) o.selected = true;
    sel.append(o);
  });
  sel.addEventListener('change', () => {
    est.puente.cadena = Number(sel.value);
  });
  const fila = el('div', 'campo-max');
  fila.append(sel, campo('cctp', `${t('app.cantidad')} (USDC)`));
  art.append(fila);
  const traer = est.puente.modo === 'traer';
  const pk = cartera.proveedor?.esPasskey;
  if (traer && pk) art.append(el('p', 'sub', t('cc.passkey', { d: cartera.cuenta })));
  const acc = el('div', 'acciones');
  acc.append(boton(traer ? t('cc.traerBoton') : t('cc.enviarBoton'), () => (traer ? traerAArc() : enviarDesdeArc()), { desactivado: est.operando || (traer && pk) }));
  art.append(acc);
  if (est.puente.siguiendo) {
    const s = el('p', 'sub');
    s.append(est.puente.siguiendo.texto, ' ');
    if (est.puente.siguiendo.url) s.append(enlace(est.puente.siguiendo.url, t('op.ver')));
    art.append(s);
  }
  return art;
}

function el(etiqueta, clase, texto) {
  const n = document.createElement(etiqueta);
  if (clase) n.className = clase;
  if (texto !== undefined) n.textContent = texto;
  return n;
}
function enlace(href, texto) {
  const a = el('a', null, texto);
  a.href = href;
  a.rel = 'noopener';
  a.target = '_blank';
  return a;
}
function boton(texto, fn, o = {}) {
  const b = el('button', `boton${o.clase ? ` ${o.clase}` : ''}`, texto);
  b.type = 'button';
  b.disabled = Boolean(o.desactivado) || est.operando;
  b.addEventListener('click', fn);
  return b;
}
async function copiarTexto(texto, b) {
  let ok = false;
  try {
    await navigator.clipboard.writeText(texto);
    ok = true;
  } catch {
    // Sin permiso para el portapapeles: copia con un textarea oculto (Safari antiguo).
    const ta = document.createElement('textarea');
    ta.value = texto;
    ta.setAttribute('readonly', '');
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.append(ta);
    ta.select();
    ta.setSelectionRange(0, texto.length);
    try { ok = document.execCommand('copy'); } catch { ok = false; }
    ta.remove();
  }
  if (!b?.isConnected) return;
  b.textContent = ok ? t('app.copiada') : t('app.copiarFallo');
  setTimeout(() => { if (b.isConnected) b.textContent = t('app.copiar'); }, 2500);
}
function filas(dl, pares) {
  for (const [k, v] of pares) dl.append(el('dt', null, k), el('dd', null, v));
}
const vaciar = (n) => {
  while (n.firstChild) n.removeChild(n.firstChild);
};
const caja = (id) => document.getElementById(id);

function pintar() {
  pintarApp(false); // también repinta los mercados
  pintarOraculos();
  pintarSubastas();
}

/* PANEL (estructura de panel de préstamos: resumen, tus garantías, tus préstamos y mercados) */

/** Factor de salud: garantía × precio × LLTV ÷ deuda (en WAD). null si no hay deuda. */
function factorSalud(garantia, precio, deuda, lltv) {
  if (deuda <= 0n) return null;
  const valor = (garantia * precio) / 10n ** 20n;
  return (valor * lltv) / deuda;
}
const txtSalud = (hf) => (hf === null ? '∞' : nf(2).format(Number(hf / 10n ** 14n) / 1e4));
const claseSalud = (hf) => (hf === null || hf >= 15n * 10n ** 17n ? 'bien' : hf >= 11n * 10n ** 17n ? 'vigilar' : 'peligro');
function chipSalud(hf) {
  return el('span', `salud ${claseSalud(hf)}`, txtSalud(hf));
}

/** Resultado de cambiar la garantía en `dg` y la deuda en `dd` (unidades del token), con el precio vigente. */
function simular(m, dg, dd) {
  const n = numeros(m);
  const garantia = n.pos.garantia + dg > 0n ? n.pos.garantia + dg : 0n;
  const deuda = n.deuda + dd > 0n ? n.deuda + dd : 0n;
  const valor = (garantia * n.precio) / 10n ** 20n;
  return {
    garantia,
    deuda,
    salud: factorSalud(garantia, n.precio, deuda, m.lltv),
    ltv: valor > 0n && deuda > 0n ? Number((deuda * 1_000_000n) / valor) / 10_000 : 0,
    precioLiq: garantia > 0n && deuda > 0n ? (deuda * 10n ** 20n * WAD) / (garantia * m.lltv) : 0n,
  };
}

/** Garantía que se puede retirar sin pasar del LLTV (con un 1 % de margen). */
function maxRetirable(m, n) {
  if (n.deuda === 0n) return n.pos.garantia;
  if (n.precio === 0n) return 0n;
  const minima = (n.deuda * 10n ** 20n * WAD * 101n) / (n.precio * m.lltv * 100n);
  return n.pos.garantia > minima ? n.pos.garantia - minima : 0n;
}

function botonCabecera() {
  // v0.5: con la cuenta conectada, en el móvil la portada se acorta y la guía sube.
  document.body.classList.toggle('conectado', Boolean(est.usuario));
  const b = caja('cartera-cab');
  if (!b) return;
  if (est.usuario) {
    b.textContent = est.usuario.id;
    b.classList.add('conectada');
  } else {
    b.textContent = est.conectando ? t('app.conectando') : t('cab.conectar');
    b.classList.remove('conectada');
  }
  b.disabled = est.conectando;
}

function avisoOperacion() {
  if (!est.op) return null;
  const p = el('p', `aviso ${est.op.tipo}`, est.op.texto);
  if (est.op.idTx) {
    p.append(' ');
    p.append(enlace(`${CFG.explorador}/tx/${est.op.idTx}`, t('op.ver')));
  }
  if (est.op.abrir) {
    p.append(' ');
    const a = el('a', 'boton pequeno', est.op.abrir.texto);
    a.href = est.op.abrir.url;
    a.target = '_blank';
    a.rel = 'noopener';
    p.append(a);
  }
  return p;
}

/** El aviso de la operación en curso, fijo abajo: se ve esté donde esté el usuario (el grifo, los mercados…). Con la
 * ventana de operación abierta no hace falta: ella lo lleva dentro. */
let ocultarToast = null;
function pintarToast() {
  const caj = caja('toast');
  if (!caj) return;
  clearTimeout(ocultarToast);
  vaciar(caj);
  const aviso = est.ventana ? null : avisoOperacion();
  if (!aviso) {
    caj.hidden = true;
    return;
  }
  caj.className = `toast ${est.op.tipo}`;
  caj.append(aviso);
  if (est.op.tipo !== 'info') {
    const x = el('button', 'cerrar', '×');
    x.type = 'button';
    x.setAttribute('aria-label', t('v.cerrarAviso'));
    x.addEventListener('click', () => {
      est.op = null;
      pintarToast();
    });
    caj.append(x);
  }
  caj.hidden = false;
  if (est.op.tipo === 'ok') {
    const op = est.op;
    ocultarToast = setTimeout(() => {
      if (est.op === op) {
        est.op = null;
        pintarToast();
      }
    }, 15_000);
  }
}

function cifra(valor, etiqueta, extra) {
  const d = el('div', 'cifra');
  const v = el('strong', null, valor);
  if (extra) v.append(' ', extra);
  d.append(v, el('span', null, etiqueta));
  return d;
}

function pintarApp(forzar = true) {
  botonCabecera();
  pintarVentana(forzar);
  pintarToast();
  // Las tarjetas de mercados enseñan la posición del usuario en sus detalles: se repintan con el panel.
  pintarMercados();
  pintarPrestamistas();
  pintarGuia();
  pintarPuente(forzar);
  pintarCartera(forzar);
}

/* VISTAS (v0.5): Inicio · Mercados · Mi cartera · Puente, con el #hash de la dirección */
const VISTAS = ['inicio', 'mercados', 'prestar', 'cartera', 'puente'];
// Anclas de antes y secciones de dentro de una vista: abren su vista y bajan hasta ellas.
const ANCLAS = { app: 'cartera', como: 'inicio', pruebas: 'inicio', pronto: 'inicio', oraculo: 'mercados', subastas: 'mercados' };
let vista = 'inicio';
function leerHash() {
  const h = location.hash.slice(1);
  if (VISTAS.includes(h)) return { vista: h, ancla: null };
  if (Object.hasOwn(ANCLAS, h)) return { vista: ANCLAS[h], ancla: h };
  return null;
}
function aplicarVista(desplazar = true) {
  const r = leerHash();
  if (r) vista = r.vista;
  document.body.dataset.vista = vista;
  for (const a of document.querySelectorAll('[data-vista-link]')) {
    const activa = a.getAttribute('data-vista-link') === vista;
    a.classList.toggle('activa', activa);
    if (activa) a.setAttribute('aria-current', 'page');
    else a.removeAttribute('aria-current');
  }
  if (!desplazar || !r) return;
  if (r.ancla) requestAnimationFrame(() => caja(r.ancla)?.scrollIntoView());
  else window.scrollTo(0, 0);
}
function irA(v) {
  if (location.hash === `#${v}`) aplicarVista();
  else location.hash = v;
}

/* GUÍA DE INICIO (v0.5): cuatro pasos con su check, según el estado real de la cuenta */
const mercadoUsdDe = (token) => CFG.mercados.find((m) => m.garantia.id === token.id && !m.prestamo.euro);
const dolares6 = (v) => `$${nf(2).format(Number(v) / 1e6)}`;
const importe = (v, m) => `${m.prestamo.euro ? '€' : '$'}${nf(2).format(Number(v) / 10 ** m.prestamo.decimales)}`;
const precioTexto = (p18, m) => `${m.prestamo.euro ? '€' : '$'}${nf(2).format(Number(p18 / 10n ** 14n) / 1e4)}`;
/** Valor en dólares (6 decimales) de lo que la cuenta tiene de una acción, al precio de su mercado en USDC. */
function valorToken(x) {
  const m = mercadoUsdDe(x);
  if (!m) return 0n;
  return (saldo(x) * numeros(m).precio) / 10n ** BigInt(x.decimales + 12);
}

function pasosGuia() {
  const u = est.usuario;
  const nums = CFG.mercados.map((m) => ({ m, n: numeros(m) }));
  const conGarantia = nums.filter(({ n }) => n.pos.garantia > 0n);
  const conDeuda = nums.filter(({ n }) => n.deuda > 0n);
  const hecho = [
    Boolean(u && (u.gas > 0n || saldo(CFG.prestamo) > 0n)),
    Boolean(u && TOKENS_GRIFO.some((x) => saldo(x) > 0n)),
    conGarantia.length > 0,
    conDeuda.length > 0,
  ];
  // Un paso hecho da por hechos los anteriores (quien ya pidió prestado tiene USDC, aunque no viniera del grifo).
  for (let i = hecho.length - 2; i >= 0; i--) hecho[i] = hecho[i] || hecho[i + 1];
  return { hecho, conGarantia, conDeuda };
}

function pintarGuia() {
  const nodo = caja('guia');
  if (!nodo) return;
  vaciar(nodo);
  const u = est.usuario;
  const { hecho, conGarantia, conDeuda } = pasosGuia();
  const n = hecho.filter(Boolean).length;
  const actual = u ? hecho.indexOf(false) : -1;
  const art = el('article', 'guia');
  const cab = el('div', 'guia-cab');
  cab.append(el('h3', null, t('guia.titulo')), el('span', 'sub', t('guia.progreso', { n })));
  const barra = el('div', 'guia-barra');
  const relleno = el('span');
  relleno.style.width = `${(n / 4) * 100}%`;
  barra.append(relleno);
  art.append(cab, barra);

  if (!u) {
    const p = el('div', 'guia-conectar');
    p.append(el('p', null, t('guia.conectar')));
    const acc = el('div', 'acciones');
    const pk = passkeys()[0];
    if (pk) acc.append(boton(t('pk.crear'), () => conectarCon(pk), { desactivado: est.conectando }));
    acc.append(boton(t('guia.otraWallet'), () => empezarConexion(), { clase: pk ? 'secundario' : '', desactivado: est.conectando }));
    p.append(acc);
    art.append(p);
  }

  const claves = ['usdc', 'acciones', 'depositar', 'pedir'];
  const ol = el('ol', 'guia-pasos');
  claves.forEach((k, i) => {
    const li = el('li', `guia-paso ${hecho[i] ? 'hecho' : i === actual ? 'actual' : 'pendiente'}`);
    li.append(el('span', 'guia-num', hecho[i] ? '✓' : String(i + 1)));
    const cuerpo = el('div');
    cuerpo.append(el('strong', null, t(`guia.${k}`)));
    if (i === actual) {
      cuerpo.append(el('p', null, t(`guia.${k}Texto`)));
      const acc = el('div', 'acciones');
      if (k === 'usdc') {
        acc.append(boton(t('app.copiar'), (e) => copiarTexto(u.evm, e.currentTarget), { clase: 'pequeno' }));
        const a = enlace(CFG.grifoUsdc, `${t('grifo.usdc')} ↗`);
        a.className = 'boton secundario pequeno';
        acc.append(a);
      } else if (k === 'acciones') {
        const listos = TOKENS_GRIFO.filter((x) => estadoGrifo(x).tipo === 'listo');
        if (listos.length) acc.append(boton(t('grifo.todos', { n: listos.length }), () => pedirGrifo(listos), { clase: 'pequeno' }));
        else cuerpo.append(el('p', 'sub', t('guia.accionesEspera')));
        acc.append(boton(t('guia.verCartera'), () => irA('cartera'), { clase: 'secundario pequeno' }));
      } else if (k === 'depositar') {
        // La acción que más vale en la wallet, en su mercado en USDC.
        const x = TOKENS_GRIFO.filter((y) => saldo(y) > 0n && mercadoUsdDe(y)).sort((a, b) => (valorToken(b) > valorToken(a) ? 1 : -1))[0];
        if (x) acc.append(boton(t('guia.depositarBoton', { s: x.simbolo }), () => abrirVentana(mercadoUsdDe(x), 'depositar'), { clase: 'pequeno' }));
        acc.append(boton(t('guia.elegirMercado'), () => irA('mercados'), { clase: 'secundario pequeno' }));
      } else if (k === 'pedir') {
        const { m, n: nm } = conGarantia.sort((a, b) => (aUsd(b.n.valor, b.m) > aUsd(a.n.valor, a.m) ? 1 : -1))[0];
        acc.append(boton(t('guia.pedirBoton', { s: m.prestamo.simbolo }), () => abrirVentana(m, 'pedir'), { clase: 'pequeno' }));
        if (!nm.estado.abierto) cuerpo.append(el('p', 'sub', t('app.mercadoCerradoAviso')));
      }
      cuerpo.append(acc);
    }
    li.append(cuerpo);
    ol.append(li);
  });
  art.append(ol);

  if (n === 4) {
    const fin = el('div', 'guia-final');
    fin.append(el('p', null, t('guia.listo')));
    const acc = el('div', 'acciones');
    const conEscudo = conDeuda[0]?.m;
    if (CFG.escudo && conEscudo) acc.append(boton(t('guia.escudoBoton'), () => abrirVentana(conEscudo, 'escudo'), { clase: 'pequeno' }));
    acc.append(boton(t('guia.verCartera'), () => irA('cartera'), { clase: 'secundario pequeno' }));
    fin.append(acc);
    art.append(fin);
  }
  nodo.append(art);
}

/* PRESTAR (v0.5.2): la vista del prestamista, con todos los mercados por APY de depósito */
function pintarPrestamistas() {
  const co = caja('prestar-contenido');
  if (!co) return;
  vaciar(co);
  if (!est.mercados.size) {
    co.append(el('p', est.error ? 'error' : 'cargando', est.error ? t('comun.error') : t('nav.cargando')));
    return;
  }
  const filtro = est.filtroPrestar || 'todos';
  const filas = CFG.mercados
    .map((m) => ({ m, d: est.mercados.get(m.valor), n: numeros(m) }))
    .filter(({ d }) => d);

  // Resumen: lo tuyo si estás conectado; si no, lo del protocolo
  const res = el('div', 'mk-resumen');
  const cab = el('div', 'mk-resumen-cab');
  cab.append(el('h3', null, t('pv.resumen')), el('span', 'sub', t('mk.cuenta', { n: filas.length })));
  const cifras = el('div', 'mk-cifras');
  const cifraMk = (clave, valor) => {
    const c = el('div', 'mk-cifra');
    c.append(el('span', 'sub', t(clave)), el('strong', null, valor));
    return c;
  };
  let total = 0n;
  let libre = 0n;
  let mejor = 0;
  let tuyo = 0n;
  let alAnio = 0;
  for (const { m, d, n } of filas) {
    total += aUsd(d.depositado, m);
    libre += aUsd(n.libre, m);
    mejor = Math.max(mejor, apyDeposito(d));
    const mio = aUsd(n.prestado, m);
    tuyo += mio;
    alAnio += (Number(mio) / 1e6) * (apyDeposito(d) / 100);
  }
  if (est.usuario && tuyo > 0n) {
    cifras.append(
      cifraMk('pv.tuTotal', dolares6(tuyo)),
      cifraMk('pv.apyMedio', pctNum((alAnio / (Number(tuyo) / 1e6)) * 100)),
      cifraMk('pv.alAnio', `$${nf(2).format(alAnio)}`),
    );
  } else {
    cifras.append(cifraMk('pv.total', dolares(total)), cifraMk('pv.mejor', pctNum(mejor)), cifraMk('pv.libreTotal', dolares(libre)));
  }
  res.append(cab, cifras);
  co.append(res);

  // Filtro por moneda prestada
  const monedas = [...new Set(CFG.mercados.map((m) => m.prestamo.simbolo))];
  if (monedas.length > 1) {
    const chips = el('div', 'chips');
    for (const k of ['todos', ...monedas]) {
      const b = el('button', `chip${filtro === k ? ' activo' : ''}`, k === 'todos' ? t('pv.todos') : k);
      b.type = 'button';
      b.addEventListener('click', () => {
        est.filtroPrestar = k;
        pintarPrestamistas();
      });
      chips.append(b);
    }
    co.append(chips);
  }

  const lista = el('div', 'pv-lista');
  const visibles = filas.filter(({ m }) => filtro === 'todos' || m.prestamo.simbolo === filtro);
  // Primero donde ya prestas; luego por APY de depósito y por liquidez.
  visibles.sort((a, b) => (b.n.prestado > 0n) - (a.n.prestado > 0n) || apyDeposito(b.d) - apyDeposito(a.d) || Number(b.d.depositado - a.d.depositado));
  for (const { m, d, n } of visibles) lista.append(tarjetaPrestamista(m, d, n));
  co.append(lista);
  co.append(el('p', 'sub pv-riesgo', t('pv.riesgo')));
}

function tarjetaPrestamista(m, d, n) {
  const p = m.prestamo;
  const c = catalogoDe(m.accion);
  const art = el('article', 'pv-tarjeta');
  art.dataset.valor = m.valor;
  const cab = el('div', 'mk-cab');
  const tit = el('div', 'mk-titulo');
  tit.append(el('strong', null, `${p.simbolo} · ${c?.nombre || m.nombre}`), el('span', 'sub', t('pv.garantia', { s: m.garantia.simbolo })));
  const apy = el('div', 'mk-precio');
  apy.append(el('strong', 'pv-apy', pctNum(apyDeposito(d))), el('span', 'sub', 'APY'));
  cab.append(icono(m.accion, c?.sector), tit, apy);
  art.append(cab);
  const uso = usoDe(d) * 100;
  const barra = el('div', 'uso-barra');
  barra.setAttribute('aria-hidden', 'true');
  const relleno = el('span');
  relleno.style.width = `${Math.min(100, Math.max(uso > 0 ? 2 : 0, uso))}%`;
  barra.append(relleno);
  const datos = el('div', 'pv-datos');
  const dato = (clave, valor) => {
    const x = el('div');
    x.append(el('span', 'sub', t(clave)), el('strong', null, valor));
    return x;
  };
  datos.append(
    dato('pv.depositado', `${cant(d.depositado, p.decimales, 2)} ${p.simbolo}`),
    dato('pv.libre', `${cant(n.libre, p.decimales, 2)} ${p.simbolo}`),
    dato('pv.uso', pctNum(uso)),
  );
  if (est.usuario && n.prestado > 0n) datos.append(dato('pv.tuyo', `${cant(n.prestado, p.decimales, 2)} ${p.simbolo}`));
  art.append(datos, barra);
  const acc = el('div', 'acciones');
  const ir = (modo) => (est.usuario ? abrirVentana(m, 'prestar', { modoPrestar: modo }) : empezarConexion());
  acc.append(boton(t('pv.prestar'), () => ir('poner'), { clase: 'pequeno' }));
  if (est.usuario && n.prestado > 0n) acc.append(boton(t('pv.retirar'), () => ir('quitar'), { clase: 'secundario pequeno' }));
  art.append(acc);
  return art;
}

/* PUENTE (v0.5): la tarjeta de CCTP en su propia vista */
function pintarPuente(forzar = true) {
  const nodo = caja('puente-contenido');
  if (!nodo) return;
  const activo = document.activeElement;
  if (!forzar && activo && activo.tagName === 'INPUT' && nodo.contains(activo)) return;
  vaciar(nodo);
  if (!CFG.cctp) return;
  if (!est.usuario) {
    const a = el('article', 'tarjeta');
    a.append(el('p', null, t('puente.conectar')));
    const acc = el('div', 'acciones');
    const pk = passkeys()[0];
    if (pk) acc.append(boton(t('pk.crear'), () => conectarCon(pk), { desactivado: est.conectando }));
    acc.append(boton(t('guia.otraWallet'), () => empezarConexion(), { clase: pk ? 'secundario' : '', desactivado: est.conectando }));
    a.append(acc);
    nodo.append(a);
  } else nodo.append(tarjetaPuente());
  const cad = el('p', 'sub cadenas');
  cad.append(`${t('puente.cadenas')} `);
  for (const c of CFG.cctp.cadenas) cad.append(el('span', 'mk-etiqueta', c.nombre), ' ');
  nodo.append(cad);
}

/* MI CARTERA (v0.5): cuenta, posiciones, tokens y actividad */
function tipoCartera() {
  const p = cartera.proveedor;
  if (p?.esPasskey) return t('cartera.tipoPasskey');
  if (p?.esWalletConnect) return t('cartera.tipoWc', { w: p.nombreWallet?.() || 'WalletConnect' });
  return walletsNavegador().find((x) => x.id === cartera.id)?.nombre || t('app.otraWallet');
}

function totales(nums) {
  let valor = 0n;
  let deuda = 0n;
  let puedes = 0n;
  let prestado = 0n;
  let peor = null;
  for (const { m, n } of nums) {
    valor += aUsd(n.valor, m);
    prestado += aUsd(n.prestado, m);
    deuda += aUsd(n.deuda, m);
    if (n.estado.abierto) puedes += aUsd(n.recomendado, m);
    const hf = factorSalud(n.pos.garantia, n.precio, n.deuda, m.lltv);
    if (hf !== null && (peor === null || hf < peor)) peor = hf;
  }
  let wallet = asociado(CFG.prestamo) ? saldo(CFG.prestamo) : est.usuario.gas / 10n ** 12n;
  if (CFG.eurc && est.euro) wallet += (saldo(CFG.eurc) * est.euro) / WAD;
  for (const x of TOKENS_GRIFO) wallet += valorToken(x);
  return { valor, deuda, puedes, peor, wallet, prestado };
}

function pintarCartera(forzar = true) {
  const co = caja('app-contenido');
  if (!co) return;
  // Los refrescos periódicos no repintan mientras el usuario escribe en un campo (perdería el foco).
  const activo = document.activeElement;
  if (!forzar && activo && activo.tagName === 'INPUT' && co.contains(activo)) return;
  vaciar(co);

  if (!est.usuario) {
    const a = el('article', 'tarjeta conectar');
    a.append(el('p', null, t('app.intro')));
    const lista = wallets();
    if (!walletsNavegador().length && !est.eligiendo) {
      // Sin wallet en el navegador: cuenta con passkey (v0.4), WalletConnect (sin salir de la página) o abrir la página
      // en la app de MetaMask.
      a.append(el('p', 'sub', t('app.sinWallet')));
      const fila = el('div', 'acciones');
      for (const w of passkeys()) fila.append(boton(w.nombre, () => conectarCon(w), { desactivado: est.conectando, clase: w === passkeys()[0] ? '' : 'secundario' }));
      fila.append(boton(est.conectando ? t('app.conectando') : t('app.conectarMovil'), () => conectarCon(WALLETCONNECT), { desactivado: est.conectando, clase: CFG.circle ? 'secundario' : '' }));
      const mm = enlace(`https://metamask.app.link/dapp/${location.host}${location.pathname}`, t('app.abrirMetamask'));
      mm.className = 'boton secundario pequeno';
      fila.append(mm);
      a.append(fila);
    } else if (est.eligiendo || lista.length > 1) {
      a.append(el('p', 'sub', t('app.elegirWallet')));
      const fila = el('div', 'acciones');
      for (const w of lista) {
        const b = boton(w.id === 'walletconnect' ? t('app.walletConnect') : w.nombre || t('app.otraWallet'), () => conectarCon(w), { desactivado: est.conectando, clase: w.id === 'walletconnect' ? 'secundario' : '' });
        if (typeof w.icono === 'string' && /^data:image\/(png|svg\+xml|webp|jpeg|gif);/.test(w.icono)) {
          const img = el('img', 'icono-wallet');
          img.src = w.icono;
          img.alt = '';
          img.width = 20;
          img.height = 20;
          b.prepend(img);
        }
        fila.append(b);
      }
      a.append(fila);
    } else {
      a.append(boton(est.conectando ? t('app.conectando') : t('app.conectar'), empezarConexion, { desactivado: est.conectando }));
    }
    const p = el('p', 'sub');
    p.append(`${t('app.redTestnet')} `);
    p.append(enlace(CFG.grifoUsdc, t('app.grifoUsdc')));
    a.append(p);
    co.append(a);
    return;
  }

  const u = est.usuario;
  const nums = CFG.mercados.map((m) => ({ m, n: numeros(m) }));
  const tot = totales(nums);

  // Cuenta: tipo, dirección completa con copiar, valor total y desglose
  const art = el('article', 'tarjeta cuenta-tarjeta');
  const fila1 = el('div', 'cuenta');
  fila1.append(el('span', 'sub cuenta-tipo', tipoCartera()), boton(t('app.desconectar'), () => desconectar(), { clase: 'secundario pequeno' }));
  art.append(fila1, el('strong', 'cuenta-id', t('app.cuenta', { c: u.id })));
  const dir = el('div', 'direccion-completa');
  const ex = enlace(`${CFG.explorador}/address/${u.evm}`, `${t('comun.verHashscan')} ↗`);
  dir.append(el('code', null, u.evm), boton(t('app.copiar'), (e) => copiarTexto(u.evm, e.currentTarget), { clase: 'secundario pequeno' }), ex);
  art.append(dir);
  const total = el('div', 'valor-total');
  const neto = tot.wallet + tot.valor + tot.prestado - tot.deuda;
  total.append(el('span', 'sub', t('cartera.total')), el('strong', null, dolares6(neto > 0n ? neto : 0n)));
  total.append(el('span', 'sub', t('cartera.desglose', { a: dolares6(tot.wallet), b: dolares6(tot.valor), d: dolares6(tot.prestado), c: dolares6(tot.deuda) })));
  art.append(total, el('span', 'sub', t('app.usdc', { h: cant(u.gas, 18, 2) })));
  co.append(art);

  if (cartera.chainId && cartera.chainId !== CADENA_HEX) {
    const p = el('div', 'aviso error');
    p.append(el('span', null, `${t('app.redMal')} `), boton(t('app.cambiarRed'), cambiarRedBoton, { clase: 'pequeno' }));
    co.append(p);
  }
  if (u.gas < 500_000_000_000_000_000n) {
    const p = el('p', 'aviso error', `${t('app.sinUsdc')} `);
    p.append(enlace(CFG.grifoUsdc, t('app.grifoUsdc')));
    co.append(p);
  }

  // Resumen
  const p = CFG.prestamo;
  const res = el('div', 'cifras');
  res.append(
    cifra(tot.valor === 0n && nums.some(({ n }) => n.pos.garantia > 0n) ? '—' : `$${nf(2).format(Number(tot.valor) / 10 ** p.decimales)}`, t('panel.resGarantia')),
    cifra(`$${cant(tot.deuda, p.decimales, 2)}`, t('panel.resDeuda')),
    cifra('', t('panel.resSalud'), chipSalud(tot.peor)),
    cifra(`$${cant(tot.puedes, p.decimales, 2)}`, t('panel.resPuedes')),
  );
  co.append(res);
  co.append(el('p', 'sub ayuda-salud', t('salud.ayuda')));

  co.append(tarjetaPosiciones(nums));
  if (u.enRetirados?.length) co.append(tarjetaRetirados(u.enRetirados));
  co.append(tarjetaGrifo());
  co.append(tarjetaActividad(u));

  if (CFG.mercados.every((m) => !estadoOraculo(est.oraculos.get(m.valor), Date.now() / 1000).abierto)) {
    co.append(el('p', 'nota', t('app.mercadoCerradoAviso')));
  }
}

function tarjetaPosiciones(nums) {
  const art = el('article', 'tarjeta posiciones');
  const con = nums.filter(({ n }) => n.pos.garantia > 0n || n.deuda > 0n || n.prestado > 0n);
  const cab = el('div', 'cabecera');
  cab.append(el('h3', null, t('pos.titulo')));
  if (con.length) cab.append(el('span', 'sub', String(con.length)));
  art.append(cab);
  if (!con.length) {
    const v = el('div', 'vacio-cta');
    v.append(el('p', 'sub', t('pos.vacio')));
    const acc = el('div', 'acciones');
    acc.append(boton(t('pos.guia'), () => irA('inicio'), { clase: 'pequeno' }), boton(t('pos.mercados'), () => irA('mercados'), { clase: 'secundario pequeno' }));
    v.append(acc);
    art.append(v);
    return art;
  }
  for (const { m, n } of con) art.append(filaPosicion(m, n));
  return art;
}

function filaPosicion(m, n) {
  const g = m.garantia;
  const p = m.prestamo;
  const c = catalogoDe(m.accion);
  const f = el('div', 'posicion');
  const cab = el('div', 'posicion-cab');
  const tit = el('div', 'mk-titulo');
  tit.append(el('strong', null, c?.nombre || m.nombre), el('span', 'sub', `${g.simbolo} → ${p.simbolo}`));
  const hf = factorSalud(n.pos.garantia, n.precio, n.deuda, m.lltv);
  const prestamista = n.pos.garantia === 0n && n.deuda === 0n;
  const mercadoD = est.mercados.get(m.valor);
  cab.append(icono(m.accion, c?.sector), tit, prestamista ? el('span', 'salud bien', `${pctNum(apyDeposito(mercadoD))} APY`) : chipSalud(hf));
  f.append(cab);
  const datos = el('div', 'posicion-datos');
  if (n.prestado > 0n) {
    const dp = el('div');
    dp.append(el('span', 'sub', t('pos.prestado')), el('strong', null, `${cant(n.prestado, p.decimales, 2)} ${p.simbolo}`), el('span', 'sub', `${pctNum(apyDeposito(mercadoD))} APY`));
    datos.append(dp);
  }
  if (prestamista) {
    f.append(datos);
    const acc = el('div', 'acciones');
    acc.append(boton(t('pos.prestarBoton'), () => abrirVentana(m, 'prestar'), { clase: 'secundario pequeno' }));
    f.append(acc);
    return f;
  }
  const d1 = el('div');
  d1.append(el('span', 'sub', t('pos.garantia')), el('strong', null, `${cant(n.pos.garantia, g.decimales)} ${g.simbolo}`), el('span', 'sub', n.precio > 0n ? importe(n.valor, m) : '—'));
  const mercado = est.mercados.get(m.valor);
  const d2 = el('div');
  d2.append(el('span', 'sub', t('pos.deuda')), el('strong', null, `${cant(n.deuda, p.decimales, 2)} ${p.simbolo}`), el('span', 'sub', mercado?.tasa != null ? `${pctNum(apyPrestamo(mercado))} APY` : '—'));
  datos.append(d1, d2);
  f.append(datos);
  if (n.deuda > 0n && n.valor > 0n) {
    // Uso del límite: deuda ÷ (garantía × LLTV). Al 100 %, la posición se puede liquidar.
    const limite = (n.valor * m.lltv) / WAD;
    const uso = limite > 0n ? Number((n.deuda * 10_000n) / limite) / 100 : 0;
    const bloque = el('div', 'uso');
    const fila = el('div', 'uso-fila');
    fila.append(el('span', null, t('pos.uso', { p: pctNum(Math.min(uso, 999)) })), el('span', 'sub', t('pos.liq', { x: precioTexto(n.precioLiq, m) })));
    const barra = el('div', `uso-barra ${claseSalud(hf)}`);
    barra.setAttribute('aria-hidden', 'true');
    const relleno = el('span');
    relleno.style.width = `${Math.min(100, Math.max(2, uso))}%`;
    barra.append(relleno);
    bloque.append(fila, barra);
    f.append(bloque);
  }
  const esc = est.usuario?.escudo?.get(m.valor);
  if (esc && esc.presupuesto > 0n) f.append(el('span', 'insignia-escudo', t('pos.escudo', { x: cant(esc.presupuesto, p.decimales, 2), s: p.simbolo })));
  const acc = el('div', 'acciones');
  acc.append(boton(t('panel.gestionar'), () => abrirVentana(m, n.deuda > 0n ? 'devolver' : 'retirar'), { clase: 'secundario pequeno' }));
  if (n.estado.abierto && n.puedePedir > 0n) acc.append(boton(t('pos.pedir'), () => abrirVentana(m, 'pedir'), { clase: 'secundario pequeno' }));
  if (CFG.escudo && n.deuda > 0n) acc.append(boton(t('pos.escudoBoton'), () => abrirVentana(m, 'escudo'), { clase: 'secundario pequeno' }));
  if (n.prestado > 0n) acc.append(boton(t('pos.prestarBoton'), () => abrirVentana(m, 'prestar'), { clase: 'secundario pequeno' }));
  f.append(acc);
  return f;
}

/* Actividad: las operaciones hechas desde este navegador (localStorage, por cuenta), con su enlace al explorador. */
const claveActividad = () => `h10x.arc.actividad.${cartera.cuenta}`;
function leerActividad() {
  if (!cartera.cuenta) return [];
  try {
    const l = JSON.parse(localStorage.getItem(claveActividad()) || '[]');
    if (!Array.isArray(l)) return [];
    return l.filter((a) => a && typeof a.texto === 'string' && Number.isFinite(a.cuando) && (a.url === null || (typeof a.url === 'string' && a.url.startsWith('https://'))));
  } catch {
    return [];
  }
}
function anotarActividad(texto, hash, ok, explorador = CFG.explorador) {
  if (!cartera.cuenta) return;
  const url = typeof hash === 'string' && /^0x[0-9a-fA-F]{64}$/.test(hash) && /^https:\/\//.test(explorador || '') ? `${explorador.replace(/\/$/, '')}/tx/${hash}` : null;
  try {
    const l = leerActividad();
    l.unshift({ texto: String(texto).slice(0, 160), url, ok: Boolean(ok), cuando: Math.floor(Date.now() / 1000) });
    localStorage.setItem(claveActividad(), JSON.stringify(l.slice(0, 20)));
  } catch {
    /* sin almacenamiento */
  }
}
function tarjetaActividad(u) {
  const art = el('article', 'tarjeta');
  const cab = el('div', 'cabecera');
  cab.append(el('h3', null, t('act.titulo')), el('span', 'sub', t('act.nota')));
  art.append(cab);
  const lista = leerActividad();
  if (!lista.length) art.append(el('p', 'sub', t('act.vacio')));
  else {
    const ul = el('ul', 'actividad');
    for (const a of lista.slice(0, 8)) {
      const li = el('li');
      li.append(el('span', a.ok ? 'act-ok' : 'act-fallo', a.ok ? '✓' : '✕'));
      const medio = el('div');
      medio.append(el('span', null, a.texto), el('span', 'sub', fechaHora(a.cuando)));
      li.append(medio, a.url ? enlace(a.url, t('op.ver')) : el('span'));
      ul.append(li);
    }
    art.append(ul);
  }
  const pie = el('p', 'sub');
  pie.append(enlace(`${CFG.explorador}/address/${u.evm}`, `${t('act.todo')} ↗`));
  art.append(pie);
  return art;
}

/** Tus tokens (v0.5): cada uno con su icono, saldo, valor y su botón de grifo (una petición al día por token). */
function iconoMoneda(simbolo) {
  const i = el('span', 'icono monograma moneda', simbolo === 'EURC' ? '€' : '$');
  i.style.setProperty('--claro', '#dbe8ff');
  i.style.setProperty('--oscuro', simbolo === 'EURC' ? '#1d4ed8' : '#2775ca');
  i.setAttribute('aria-hidden', 'true');
  return i;
}
function tarjetaGrifo() {
  const art = el('article', 'tarjeta grifo');
  const cab = el('div', 'cabecera');
  cab.append(el('h3', null, t('cartera.tokens')), el('span', 'sub', t('grifo.unaVez')));
  art.append(cab);
  const lista = el('ul', 'grifo-lista');
  const fila = (icon, simbolo, cantidad, valor, b) => {
    const li = el('li');
    const izq = el('div');
    izq.append(el('strong', null, simbolo), el('span', 'sub', valor ? t('cartera.tienesValor', { x: cantidad, v: valor }) : t('grifo.tienes', { x: cantidad })));
    li.append(icon, izq, b);
    lista.append(li);
  };
  const usdc = saldo(CFG.prestamo);
  const bu = enlace(CFG.grifoUsdc, `${t('grifo.usdc')} ↗`);
  bu.className = 'boton secundario pequeno';
  fila(iconoMoneda('USDC'), CFG.prestamo.simbolo, cant(usdc, CFG.prestamo.decimales, 2), null, bu);
  if (CFG.eurc) {
    const b = enlace(CFG.grifoUsdc, `${t('grifo.usdc')} ↗`);
    b.className = 'boton secundario pequeno';
    const v = saldo(CFG.eurc);
    fila(iconoMoneda('EURC'), CFG.eurc.simbolo, cant(v, CFG.eurc.decimales, 2), v > 0n && est.euro ? `≈ ${dolares6((v * est.euro) / WAD)}` : null, b);
  }
  for (const x of TOKENS_GRIFO) {
    const e = estadoGrifo(x);
    let b;
    if (e.tipo === 'listo') b = boton(t('grifo.pedir', { n: nfMax(0).format(x.grifo) }), () => pedirGrifo([x]), { clase: 'secundario pequeno' });
    else if (e.tipo === 'espera') {
      b = boton(t('grifo.espera', { h: duracion(e.hasta - Date.now() / 1000) }), () => undefined, { clase: 'secundario pequeno', desactivado: true });
      b.title = fechaHora(e.hasta);
    } else b = boton(t('grifo.vacio'), () => undefined, { clase: 'secundario pequeno', desactivado: true });
    const m = mercadoUsdDe(x);
    const v = valorToken(x);
    fila(icono(m?.accion ?? x.simbolo, catalogoDe(m?.accion)?.sector), x.simbolo, cant(saldo(x), x.decimales, 4), v > 0n ? dolares6(v) : null, b);
  }
  art.append(lista);
  const listos = TOKENS_GRIFO.filter((x) => estadoGrifo(x).tipo === 'listo');
  if (listos.length > 1) {
    const pie = el('div', 'acciones');
    pie.append(boton(t('grifo.todos', { n: listos.length }), () => pedirGrifo(listos)));
    art.append(pie);
  }
  art.append(el('p', 'sub', t('grifo.usdcNota')));
  return art;
}

/** Garantía que la cuenta aún tiene en mercados retirados (versiones anteriores), con un botón para recuperarla. */
function tarjetaRetirados(lista) {
  const art = el('article', 'tarjeta');
  art.append(el('h3', null, t('retirados.titulo')), el('p', 'sub', t('retirados.texto')));
  for (const { r, partes, garantia } of lista) {
    const g = r.garantia;
    const f = el('div', 'fila-pos');
    const izq = el('div');
    izq.append(el('strong', null, `${cant(garantia, g.decimales)} ${g.simbolo}`), el('span', 'sub', t('retirados.mercado', { s: g.simbolo, v: r.version })));
    f.append(izq);
    if (partes > 0n) f.append(el('span', 'sub', t('retirados.conDeuda')));
    else f.append(boton(t('retirados.recuperar'), () => recuperarRetirado(r, garantia), { clase: 'secundario pequeno' }));
    art.append(f);
  }
  return art;
}

function recuperarRetirado(r, garantia) {
  const g = r.garantia;
  // Sin deuda, Morpho no consulta el oráculo (cerrado) al retirar la garantía.
  const que = t('q.recuperar', { x: cant(garantia, g.decimales), s: g.simbolo });
  operar([{ que, to: CFG.morpho.evm, data: datosRetirarGarantia(mpPalabras(CFG.prestamo.evm, g.evm, r.oraculo, r.lltv), garantia) }], que);
}

/* MERCADOS (v0.7, al estilo de la app de Aave): resumen, buscador, categorías, filtros y una tarjeta por mercado */

const normal = (x) => x.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
const nombreSector = (id) => {
  const x = CFG.sectores.find((s) => s.id === id);
  return x ? (idioma === 'es' ? x.es : x.en) : id;
};
const catalogoDe = (valor) => CFG.catalogo.find((x) => x.valor === valor);
const etiquetaGrupo = (g) => (g === 'fondos' ? t('grupo.fondos') : t('oraculo.grupo', { g }));
const GRUPOS_FILTRO = ['todos', 'A', 'B', 'C', 'fondos'];
const ANIO = 31_536_000;
/** Colores por sector para los iconos con el ticker (sin logotipos de las empresas). */
const COLOR_SECTOR = {
  demo: ['#f2b679', '#4a2c12'],
  tecnologia: ['#8fb8ff', '#203a63'],
  semis: ['#66df9c', '#123a27'],
  comunicacion: ['#c8a2ff', '#35215a'],
  consumo: ['#f2b679', '#4a2c12'],
  salud: ['#7fd6e8', '#123c46'],
  finanzas: ['#e8d27f', '#45390f'],
  industria: ['#f2937f', '#4a1d16'],
  indices: ['#9085e9', '#26205a'],
  bonos: ['#aebdb4', '#24302a'],
  materias: ['#e0c060', '#3f330c'],
};

function chipGrupo(g) {
  if (g === 'fuera') return el('span', 'grupo g-fuera', t('exp.sinGrupo'));
  return el('span', `grupo g-${g}`, etiquetaGrupo(g));
}

/** APY con interés compuesto continuo (como acumula Morpho) a partir de la tasa por segundo (WAD). */
const apyDe = (porSegundo) => Math.expm1(porSegundo * ANIO) * 100;
const usoDe = (d) => (d && d.depositado > 0n ? Number((d.prestado * 1_000_000n) / d.depositado) / 1e6 : 0);
function apyPrestamo(d) {
  return d?.tasa != null ? apyDe(Number(d.tasa) / 1e18) : 0;
}
/** El prestamista cobra el interés de lo prestado, repartido entre todo lo depositado y sin la comisión. */
function apyDeposito(d) {
  if (d?.tasa == null) return 0;
  return apyDe((Number(d.tasa) / 1e18) * usoDe(d) * (1 - Number(d.comision || 0n) / 1e18));
}

/** Cifras grandes en corto (12,5 mil · 1,2 M), como en las apps de préstamos. */
const corto = (n) => new Intl.NumberFormat(locale(), { notation: 'compact', maximumFractionDigits: 2 }).format(n);
const dolares = (unidades6) => `$${corto(Number(unidades6) / 1e6)}`;

/** Icono del valor: el de SODAX si está en sitio/iconos (con permiso); si no, el ticker sobre el color de su sector. */
function icono(valor, sector) {
  const ruta = CFG.iconos?.[valor];
  if (ruta) {
    const img = el('img', 'icono');
    img.src = ruta;
    img.alt = '';
    img.width = 40;
    img.height = 40;
    img.decoding = 'async';
    img.loading = 'lazy';
    return img;
  }
  const [claro, oscuro] = COLOR_SECTOR[sector] || COLOR_SECTOR.bonos;
  const i = el('span', `icono monograma${valor.length > 3 ? ' largo' : ''}`, valor);
  i.style.setProperty('--claro', claro);
  i.style.setProperty('--oscuro', oscuro);
  i.setAttribute('aria-hidden', 'true');
  return i;
}

/** Datos de un mercado para su tarjeta. */
function datosMercado(m) {
  const d = est.mercados.get(m.valor);
  const n = numeros(m);
  const garantia = est.garantias.get(m.garantia.id) ?? null;
  const valorGarantia = garantia !== null && n.precio > 0n ? (garantia * n.precio) / 10n ** 20n : null;
  return { d, n, garantia, valorGarantia, c: catalogoDe(m.accion) };
}

function coincide(m, x) {
  const f = est.filtro;
  if (f.sector !== 'todas' && x.c?.sector !== f.sector) return false;
  if (f.grupo !== 'todos' && m.grupo !== f.grupo) return false;
  const q = normal(f.texto.trim());
  return !q || normal(`${m.valor} ${m.garantia.simbolo} ${m.nombre}`).includes(q);
}

function pintarMercados() {
  const co = caja('lista-mercados');
  if (!co) return;
  if (!est.mercados.size) {
    vaciar(co);
    co.append(el('p', est.error ? 'error' : 'cargando', est.error ? t('comun.error') : t('nav.cargando')));
    return;
  }
  // Los controles se crean una vez: así el buscador no pierde el foco con cada refresco.
  let resumen = caja('mk-resumen');
  let lista = caja('mk-lista');
  if (!resumen || !lista) {
    vaciar(co);
    resumen = el('div', 'mk-resumen');
    resumen.id = 'mk-resumen';
    lista = el('div', 'mk-lista');
    lista.id = 'mk-lista';
    lista.setAttribute('aria-live', 'polite');
    co.append(resumen, controlesMercados(), lista);
  }
  pintarResumenMercados(resumen);
  pintarTarjetas(lista);
}

function pintarResumenMercados(nodo) {
  vaciar(nodo);
  let depositado = 0n;
  let prestado = 0n;
  let garantia = 0n;
  let conGarantia = true;
  for (const m of CFG.mercados) {
    const { d, valorGarantia } = datosMercado(m);
    if (!d) continue;
    depositado += aUsd(d.depositado, m);
    prestado += aUsd(d.prestado, m);
    if (valorGarantia === null) conGarantia = false;
    else garantia += aUsd(valorGarantia, m);
  }
  const tit = el('div', 'mk-resumen-cab');
  tit.append(el('h3', null, t('mk.resumen')), el('span', 'sub', t('mk.cuenta', { n: CFG.mercados.length })));
  const cifras = el('div', 'mk-cifras');
  const cifraMk = (clave, valor, extra) => {
    const c = el('div', 'mk-cifra');
    c.append(el('span', 'sub', t(clave)), el('strong', null, valor));
    if (extra) c.append(el('span', 'sub', extra));
    return c;
  };
  cifras.append(
    cifraMk('mk.tamano', dolares(depositado + (conGarantia ? garantia : 0n)), conGarantia ? t('mk.tamanoNota') : null),
    cifraMk('mk.disponible', dolares(depositado > prestado ? depositado - prestado : 0n)),
    cifraMk('mk.prestadoTotal', dolares(prestado)),
  );
  nodo.append(tit, cifras);
}

function controlesMercados() {
  const ctr = el('div', 'mk-controles');
  const fila = el('div', 'mk-busqueda');
  const buscar = el('input', 'buscar');
  buscar.type = 'search';
  buscar.id = 'buscar-valor';
  buscar.placeholder = t('mk.buscar');
  buscar.autocomplete = 'off';
  buscar.spellcheck = false;
  buscar.value = est.filtro.texto;
  buscar.setAttribute('aria-label', t('mk.buscar'));
  buscar.addEventListener('input', () => {
    est.filtro.texto = buscar.value;
    pintarTarjetas();
  });
  const bf = el('button', 'boton secundario pequeno mk-filtros-boton', t('mk.filtros'));
  bf.type = 'button';
  bf.id = 'mk-filtros-boton';
  bf.setAttribute('aria-expanded', String(est.filtrosAbiertos));
  bf.setAttribute('aria-controls', 'mk-filtros');
  fila.append(buscar, bf);

  // Categorías: los sectores que tienen algún mercado.
  const sectores = CFG.sectores.filter((s) => CFG.mercados.some((m) => catalogoDe(m.accion)?.sector === s.id));
  const cats = el('div', 'chips mk-categorias');
  cats.setAttribute('role', 'group');
  cats.setAttribute('aria-label', t('mk.categorias'));
  const marcarCats = () => {
    for (const b of cats.querySelectorAll('[data-sector]')) {
      const on = b.dataset.sector === est.filtro.sector;
      b.classList.toggle('activo', on);
      b.setAttribute('aria-pressed', String(on));
    }
  };
  for (const id of ['todas', ...sectores.map((s) => s.id)]) {
    const b = el('button', 'chip', id === 'todas' ? t('mk.todas') : nombreSector(id));
    b.type = 'button';
    b.dataset.sector = id;
    b.addEventListener('click', () => {
      est.filtro.sector = id;
      marcarCats();
      pintarTarjetas();
    });
    cats.append(b);
  }
  marcarCats();

  // Filtros: el grupo de riesgo, dentro de su botón.
  const filtros = el('div', 'mk-filtros');
  filtros.id = 'mk-filtros';
  filtros.hidden = !est.filtrosAbiertos;
  filtros.append(el('span', 'sub', t('mk.riesgo')));
  const grupos = el('div', 'chips');
  grupos.setAttribute('role', 'group');
  grupos.setAttribute('aria-label', t('mk.riesgo'));
  const marcarGrupos = () => {
    for (const b of grupos.querySelectorAll('[data-grupo]')) {
      const on = b.dataset.grupo === est.filtro.grupo;
      b.classList.toggle('activo', on);
      b.setAttribute('aria-pressed', String(on));
    }
    bf.classList.toggle('con-filtro', est.filtro.grupo !== 'todos');
  };
  for (const g of GRUPOS_FILTRO) {
    if (g !== 'todos' && !CFG.mercados.some((m) => m.grupo === g)) continue;
    const b = el('button', `chip${g === 'todos' ? '' : ` g-${g}`}`, t(`exp.g.${g}`));
    b.type = 'button';
    b.dataset.grupo = g;
    b.addEventListener('click', () => {
      est.filtro.grupo = g;
      marcarGrupos();
      pintarTarjetas();
    });
    grupos.append(b);
  }
  marcarGrupos();
  filtros.append(grupos, el('p', 'sub', t('mk.riesgoNota')));
  bf.addEventListener('click', () => {
    est.filtrosAbiertos = !est.filtrosAbiertos;
    filtros.hidden = !est.filtrosAbiertos;
    bf.setAttribute('aria-expanded', String(est.filtrosAbiertos));
  });

  ctr.append(fila, cats, filtros);
  return ctr;
}

function pintarTarjetas(nodo) {
  const lista = nodo || caja('mk-lista');
  if (!lista) return;
  vaciar(lista);
  const visibles = CFG.mercados
    .map((m) => ({ m, x: datosMercado(m) }))
    .filter(({ m, x }) => coincide(m, x))
    // Los más grandes primero, como en Aave (depositado más garantía); a igualdad, por ticker.
    .sort((a, b) => {
      const ta = (a.x.d?.depositado ?? 0n) + (a.x.valorGarantia ?? 0n);
      const tb = (b.x.d?.depositado ?? 0n) + (b.x.valorGarantia ?? 0n);
      return tb > ta ? 1 : tb < ta ? -1 : a.m.valor.localeCompare(b.m.valor);
    });
  if (!visibles.length) {
    lista.append(el('p', 'sub vacio', t('mk.nada')));
    return;
  }
  for (const { m, x } of visibles) lista.append(tarjetaMercado(m, x));
  lista.append(el('p', 'sub pie-rejilla', t('comun.actualizado', { h: hora(est.hora) })));
}

/** Par de etiqueta y valor (con una segunda línea opcional) dentro de la tarjeta. */
function dato(clave, valor, debajo, clase) {
  const c = el('div', `mk-dato${clase ? ` ${clase}` : ''}`);
  c.append(el('span', 'sub', t(clave)), el('strong', null, valor));
  if (debajo) c.append(el('span', 'sub', debajo));
  return c;
}

function tarjetaMercado(m, x) {
  const p = m.prestamo;
  const { d, n, garantia, valorGarantia, c } = x;
  const art = el('article', 'mk-tarjeta');
  art.dataset.valor = m.valor;

  const cab = el('div', 'mk-cab');
  const tit = el('div', 'mk-titulo');
  tit.append(el('strong', null, m.nombre), el('span', 'sub', m.garantia.simbolo));
  const precio = el('div', 'mk-precio');
  precio.append(el('strong', null, n.precio > 0n ? usd(n.precio) : '—'), el('span', `estado ${n.estado.clase}`, t(n.estado.clave, n.estado.vars)));
  cab.append(icono(m.accion, c?.sector), tit, precio);
  art.append(cab);

  const etiquetas = el('div', 'mk-etiquetas');
  etiquetas.append(chipGrupo(m.grupo), el('span', 'mk-etiqueta', `LLTV ${pctWad(m.lltv)}`));
  if (m.demo) etiquetas.append(el('span', 'mk-etiqueta mk-demo', t('mk.demo')));
  else if (c?.sector) etiquetas.append(el('span', 'mk-etiqueta', nombreSector(c.sector)));
  art.append(etiquetas);

  const rej = el('div', 'mk-datos');
  rej.append(
    dato('mk.suministrado', d ? `${corto(Number(d.depositado) / 10 ** p.decimales)} ${p.simbolo}` : '—', d ? dolares(d.depositado) : null),
    dato('mk.apyDeposito', d ? pctNum(apyDeposito(d)) : '—', null, 'derecha'),
    dato('mk.prestado', d ? `${corto(Number(d.prestado) / 10 ** p.decimales)} ${p.simbolo}` : '—', d ? dolares(d.prestado) : null),
    dato('mk.apyVariable', d?.tasa != null ? pctNum(apyPrestamo(d)) : '—', null, 'derecha'),
    dato('mk.garantia', garantia !== null ? `${corto(Number(garantia) / 10 ** m.garantia.decimales)} ${m.garantia.simbolo}` : '—', valorGarantia !== null ? dolares(valorGarantia) : null),
    dato('mk.liquidez', `${corto(Number(n.libre) / 10 ** p.decimales)} ${p.simbolo}`, dolares(n.libre), 'derecha'),
  );
  art.append(rej);

  const abierto = est.detalles.has(m.valor);
  const bd = el('button', 'boton secundario mk-ver', t(abierto ? 'mk.ocultar' : 'mk.detalles'));
  bd.type = 'button';
  bd.setAttribute('aria-expanded', String(abierto));
  bd.addEventListener('click', () => {
    if (est.detalles.has(m.valor)) est.detalles.delete(m.valor);
    else est.detalles.add(m.valor);
    pintarTarjetas();
  });
  art.append(bd);
  if (abierto) art.append(detallesMercado(m, x));
  return art;
}

function detallesMercado(m, x) {
  const p = m.prestamo;
  const { d, n, c } = x;
  const o = est.oraculos.get(m.valor);
  const det = el('div', 'mk-detalles');
  const dl = el('dl', 'datos');
  filas(dl, [
    [t('mercado.uso'), pctNum(usoDe(d) * 100)],
    [t('mercado.lltv'), pctWad(m.lltv)],
    [t('mk.franja'), pctWad(m.preLltv)],
    [t('mercado.bonus'), pctNum(lifPct(m.lltv))],
    [t('mk.grupo'), `${etiquetaGrupo(m.grupo)}${c?.peorApertura != null ? ` · ${t('mk.peor', { p: pctNum(c.peorApertura) })}` : ''}`],
  ]);
  det.append(dl);

  if (o) {
    const ahora = Date.now() / 1000;
    const ul = el('ul', 'fuentes');
    for (const f of o.fuentes) {
      const edad = ahora - f.fecha;
      const viejo = f.precio === 0n || edad > o.maxEdad || edad < -60;
      const li = el('li', viejo ? 'viejo' : null);
      const cuando = f.fecha > 0 && edad >= -60 ? ` · ${t('oraculo.hace', { t: duracion(Math.max(0, edad)) })}${viejo ? ` (${t('oraculo.viejo')})` : ''}` : '';
      li.append(el('span', null, t(`fuente.${f.tipo}`)), el('span', null, `${f.precio > 0n ? usd(f.precio) : t('oraculo.sinPrecio')}${cuando}`));
      ul.append(li);
    }
    det.append(el('h4', 'sub', t('oraculo.fuentes')), ul);
  }
  if (m.demo) {
    det.append(el('p', 'nota mk-demo-nota', t('mk.demoNota')));
    if (CFG.keeper) {
      const k = el('p', 'nota');
      k.append(`${t('mk.keeper')}: `, enlace(`${CFG.explorador}/address/${CFG.keeper.evm}`, `${CFG.keeper.evm.slice(0, 6)}…${CFG.keeper.evm.slice(-4)}`));
      det.append(k);
    }
  }

  if (est.usuario) {
    const hf = factorSalud(n.pos.garantia, n.precio, n.deuda, m.lltv);
    const tu = el('dl', 'datos');
    filas(tu, [
      [t('mk.tuGarantia'), `${cant(n.pos.garantia, m.garantia.decimales)} ${m.garantia.simbolo}`],
      [t('mk.tuDeuda'), `${cant(n.deuda, p.decimales, 2)} ${p.simbolo}`],
      ...(n.prestado > 0n ? [[t('pos.prestado'), `${cant(n.prestado, p.decimales, 2)} ${p.simbolo}`]] : []),
      [t('mk.enWallet'), asociado(m.garantia) ? `${cant(saldo(m.garantia), m.garantia.decimales)} ${m.garantia.simbolo}` : '—'],
    ]);
    const salud = el('div', 'mk-salud');
    salud.append(el('span', 'sub', t('mk.salud')), chipSalud(hf));
    det.append(el('h4', 'sub', t('mk.tuPosicion')), tu, salud);
  }

  const acc = el('div', 'acciones mk-acciones');
  const ir = (pestana) => (est.usuario ? abrirVentana(m, pestana) : empezarConexion());
  acc.append(
    boton(t('mk.depositar'), () => ir('depositar'), { clase: 'pequeno' }),
    boton(t('mk.pedir'), () => ir('pedir'), { clase: 'pequeno' }),
  );
  if (est.usuario && (n.deuda > 0n || n.pos.garantia > 0n)) {
    if (n.deuda > 0n) acc.append(boton(t('mk.devolver'), () => ir('devolver'), { clase: 'secundario pequeno' }));
    if (n.pos.garantia > 0n) acc.append(boton(t('mk.retirar'), () => ir('retirar'), { clase: 'secundario pequeno' }));
  }
  const bp = boton(t('mk.prestar', { s: p.simbolo }), () => ir('prestar'), { clase: 'secundario pequeno' });
  bp.classList.add('mk-prestar');
  acc.append(bp);
  det.append(acc);
  const enl = el('p', 'sub mk-enlaces');
  enl.append(
    enlace(`${CFG.explorador}/address/${m.oraculo.evm}`, t('mk.verOraculo')),
    ' · ',
    enlace(`${CFG.explorador}/token/${m.garantia.evm}`, t('mk.verToken')),
    ' · ',
    enlace(`${CFG.sourcify}/${m.oraculo.evm}`, t('mk.verCodigo')),
  );
  det.append(enl);
  return det;
}

/* VENTANA DE OPERACIÓN */

function campo(clave, marcador) {
  const i = el('input', 'campo');
  i.type = 'text';
  i.inputMode = 'decimal';
  i.autocomplete = 'off';
  i.placeholder = marcador;
  i.value = est.campos[clave] || '';
  i.addEventListener('input', () => {
    est.campos[clave] = i.value;
  });
  return i;
}

const PESTANAS = ['depositar', 'retirar', 'pedir', 'devolver', 'proteccion', ...(CFG.escudo ? ['escudo'] : []), 'prestar'];

function abrirVentana(m, pestana, extra = {}) {
  est.ventana = { valor: m.valor, pestana, ...extra };
  est.op = null;
  pintarApp();
  actualizarSodax();
  const i = caja('ventana')?.querySelector('input');
  if (i) i.focus();
}

function cerrarVentana() {
  if (est.operando) return;
  est.ventana = null;
  pintarApp();
}

function pintarVentana(forzar = true) {
  const v = caja('ventana');
  if (!v) return;
  if (!est.ventana || !est.usuario) {
    v.hidden = true;
    vaciar(v);
    document.body.classList.remove('con-ventana');
    return;
  }
  const activo = document.activeElement;
  if (!forzar && activo && activo.tagName === 'INPUT' && v.contains(activo)) return;
  const m = CFG.mercados.find((x) => x.valor === est.ventana.valor);
  const pest = est.ventana.pestana;
  const g = m.garantia;
  const p = m.prestamo;
  const n = numeros(m);
  vaciar(v);
  v.hidden = false;
  document.body.classList.add('con-ventana');

  const caja2 = el('div', 'ventana');
  caja2.setAttribute('role', 'dialog');
  caja2.setAttribute('aria-modal', 'true');
  caja2.setAttribute('aria-label', `${g.simbolo} → ${p.simbolo}`);
  const cab = el('div', 'cabecera');
  const tit = el('div');
  tit.append(el('h3', null, `${g.simbolo} → ${p.simbolo}`), el('span', 'sub', `${m.nombre} · ${etiquetaGrupo(m.grupo)} · LLTV ${pctWad(m.lltv)}`));
  const x = el('button', 'cerrar', '×');
  x.type = 'button';
  x.setAttribute('aria-label', t('v.cerrar'));
  x.addEventListener('click', cerrarVentana);
  cab.append(tit, x);
  caja2.append(cab);
  caja2.append(el('span', `estado ${n.estado.clase}`, t(n.estado.clave, n.estado.vars)));

  const avisoSodax = el('div');
  avisoSodax.id = 'aviso-sodax';
  caja2.append(avisoSodax);
  pintarAvisoSodax(avisoSodax, m, n);

  // Pestañas
  const tabs = el('div', 'pestanas');
  tabs.setAttribute('role', 'tablist');
  const nombres = { depositar: 'app.depositar', retirar: 'app.retirar', pedir: 'app.pedir', devolver: 'app.devolver', proteccion: 'v.proteccionCorta', escudo: 'es.pestana', prestar: 'pr.pestana' };
  for (const k of PESTANAS) {
    const b = el('button', k === pest ? 'activa' : null, t(nombres[k]));
    b.type = 'button';
    b.setAttribute('role', 'tab');
    b.setAttribute('aria-selected', String(k === pest));
    b.addEventListener('click', () => {
      est.ventana.pestana = k;
      est.op = null;
      pintarApp();
    });
    tabs.append(b);
  }
  caja2.append(tabs);

  const cuerpo = el('div', 'cuerpo');
  if (pest === 'escudo') {
    pintarEscudo(cuerpo, m);
  } else if (pest === 'prestar') {
    pintarPrestar(cuerpo, m, n, v);
  } else if (pest === 'proteccion') {
    const on = est.usuario?.autorizado.get(m.valor) === true;
    const fila = el('div', 'cabecera');
    fila.append(el('strong', null, t('app.proteccion')), el('span', `estado ${on ? 'abierto' : 'cerrado'}`, on ? t('app.activada') : t('app.desactivada')));
    cuerpo.append(fila);
    cuerpo.append(el('p', 'sub', t('app.proteccionTexto', { a: pctWad(m.preLltv), b: pctWad(m.lltv), c: pctNum(lifPct(m.lltv)) })));
    const acc = el('div', 'acciones');
    acc.append(boton(on ? t('app.desactivar') : t('app.activar'), () => proteccion(m, !on), { clase: on ? 'secundario' : '' }));
    cuerpo.append(acc);
  } else {
    const esGarantia = pest === 'depositar' || pest === 'retirar';
    const token = esGarantia ? g : p;
    const clave = `${esGarantia ? 'g' : 'p'}-${m.valor}`;
    let max;
    let info;
    if (pest === 'depositar') {
      max = saldo(g);
      info = t('v.enWallet', { x: cant(saldo(g), g.decimales), s: g.simbolo });
    } else if (pest === 'retirar') {
      max = maxRetirable(m, n);
      info = t('v.enMercado', { x: cant(n.pos.garantia, g.decimales), s: g.simbolo });
    } else if (pest === 'pedir') {
      const lim = n.recomendado < n.libre ? n.recomendado : n.libre;
      max = lim > 0n ? lim : 0n;
      info = n.pos.garantia > 0n && n.precio > 0n ? t('app.puedesPedir', { x: cant(n.puedePedir, p.decimales, 2), s: p.simbolo, y: cant(n.recomendado, p.decimales, 2), p: pctWad(m.preLltv - 20_000_000_000_000_000n) }) : t('app.liquidez', { x: cant(n.libre, p.decimales, 0), s: p.simbolo });
    } else {
      max = n.deuda < saldo(p) ? n.deuda : saldo(p);
      info = t('v.deudaActual', { x: cant(n.deuda, p.decimales, 2), s: p.simbolo });
    }
    cuerpo.append(el('p', 'sub', info));
    const fila = el('div', 'campo-max');
    const i = campo(clave, `${t('app.cantidad')} (${token.simbolo})`);
    i.addEventListener('input', () => {
      // Un aviso de validación deja de valer en cuanto cambia la cantidad.
      if (est.op?.tipo === 'error' && !est.operando) {
        est.op = null;
        for (const a of v.querySelectorAll('.aviso.error')) a.remove();
      }
      actualizarResumen(m, pest, clave, token);
    });
    const bm = el('button', 'enlace-boton', pest === 'pedir' ? t('v.maxSeguro') : t('app.max'));
    bm.type = 'button';
    bm.addEventListener('click', () => {
      est.campos[clave] = aTexto(max, token.decimales);
      i.value = est.campos[clave];
      actualizarResumen(m, pest, clave, token);
    });
    fila.append(i, bm);
    cuerpo.append(fila);

    const resumen = el('dl', 'resumen');
    resumen.id = 'resumen-op';
    cuerpo.append(el('h4', 'sub', t('v.resumen')), resumen);

    const acc = el('div', 'acciones');
    if (pest === 'depositar') acc.append(boton(t('app.depositar'), () => depositar(m), { desactivado: saldo(g) === 0n }));
    if (pest === 'retirar') acc.append(boton(t('app.retirar'), () => retirar(m), { desactivado: n.pos.garantia === 0n }));
    if (pest === 'pedir') acc.append(boton(t('app.pedir'), () => pedir(m), { desactivado: n.pos.garantia === 0n || !n.estado.abierto }));
    if (pest === 'devolver') {
      acc.append(boton(t('app.devolver'), () => devolver(m, false), { desactivado: n.deuda === 0n }));
      acc.append(boton(t('app.devolverTodo'), () => devolver(m, true), { clase: 'secundario', desactivado: n.deuda === 0n }));
    }
    cuerpo.append(acc);
  }
  const aviso = avisoOperacion();
  if (aviso) cuerpo.append(aviso);
  caja2.append(cuerpo);
  v.append(caja2);
  // La pestaña activa, a la vista (en el móvil la fila de pestañas se desplaza y «Prestar» queda a la derecha).
  requestAnimationFrame(() => {
    const fila = v.querySelector('.pestanas');
    const activa = fila?.querySelector('.activa');
    if (!fila || !activa) return;
    const a = fila.getBoundingClientRect();
    const b = activa.getBoundingClientRect();
    fila.scrollLeft += b.left - a.left - (a.width - b.width) / 2;
  });
  if (pest === 'prestar') resumenPrestar(m, est.ventana.modoPrestar || 'poner', `s-${m.valor}`);
  else if (pest !== 'proteccion' && pest !== 'escudo') {
    const esGarantia = pest === 'depositar' || pest === 'retirar';
    actualizarResumen(m, pest, `${esGarantia ? 'g' : 'p'}-${m.valor}`, esGarantia ? g : p);
  }
}

/** Precio orientativo de SODAX con el mercado cerrado (solo información: no mueve el oráculo). */
function pintarAvisoSodax(nodo, m, n) {
  const caja3 = nodo || caja('aviso-sodax');
  if (!caja3) return;
  vaciar(caja3);
  const mm = m || CFG.mercados.find((x) => x.valor === est.ventana?.valor);
  if (!mm) return;
  const nn = n || numeros(mm);
  const sx = est.sodax.get(mm.valor);
  if (!sx || nn.estado.abierto) return;
  const av = el('div', 'aviso-sodax');
  av.append(el('p', null, t('app.sodaxPrecio', { p: usd(sx.precio), h: fechaHora(sx.ts) })));
  const valorInd = (nn.pos.garantia * sx.precio) / 10n ** 20n;
  if (nn.deuda > 0n && valorInd > 0n) {
    av.append(el('p', null, t('app.sodaxLtv', { l: pctNum(Number((nn.deuda * 1_000_000n) / valorInd) / 10_000), lltv: pctWad(mm.lltv) })));
  }
  av.append(el('p', 'sub', t('app.sodaxNota')));
  caja3.append(av);
}

/** Resumen de la operación: factor de salud, LTV y precio de liquidación, ahora y después. */
function actualizarResumen(m, pest, clave, token) {
  const dl = caja('resumen-op');
  if (!dl) return;
  vaciar(dl);
  const x = aUnidades(est.campos[clave], token.decimales) || 0n;
  const dg = pest === 'depositar' ? x : pest === 'retirar' ? -x : 0n;
  const dd = pest === 'pedir' ? x : pest === 'devolver' ? -x : 0n;
  const a = simular(m, 0n, 0n);
  const b = simular(m, dg, dd);
  const cambio = (ahora, despues, cls) => {
    const dd2 = el('dd');
    dd2.append(el('span', cls ? cls(true) : null, ahora));
    if (x > 0n) dd2.append(el('span', 'flecha', ' → '), el('span', cls ? cls(false) : null, despues));
    return dd2;
  };
  const salud = el('dt', null, t('salud.titulo'));
  // Sin ningún precio todavía (ni la media), la salud y el LTV no se pueden calcular: «—», no 0,00.
  const sinPrecio = numeros(m).precio === 0n;
  const txt = (s, deuda) => (sinPrecio && deuda > 0n ? '—' : txtSalud(s));
  dl.append(salud, cambio(txt(a.salud, a.deuda), txt(b.salud, b.deuda), (antes) => (sinPrecio ? null : `salud ${claseSalud(antes ? a.salud : b.salud)}`)));
  dl.append(el('dt', null, t('app.ltv')), cambio(a.deuda > 0n && !sinPrecio ? pctNum(a.ltv) : '—', b.deuda > 0n && !sinPrecio ? pctNum(b.ltv) : '—'));
  dl.append(el('dt', null, t('app.liq')), cambio(a.precioLiq > 0n ? usd(a.precioLiq) : '—', b.precioLiq > 0n ? usd(b.precioLiq) : '—'));
}

function pintarOraculos() {
  const co = caja('oraculos');
  vaciar(co);
  if (!est.oraculos.size) {
    co.append(el('p', est.error ? 'error' : 'cargando', est.error ? t('comun.error') : t('nav.cargando')));
    return;
  }
  const ahora = Date.now() / 1000;
  for (const m of CFG.mercados) {
    const d = est.oraculos.get(m.valor);
    if (!d) continue;
    const a = el('article');
    const cab = el('div', 'cabecera');
    const tit = el('div');
    tit.append(el('h3', null, `${m.accion}/${m.prestamo.simbolo} · H10X Oracle`), el('span', 'sub', m.nombre));
    cab.append(tit, chipGrupo(m.grupo));
    a.append(cab);
    const e = estadoOraculo(d, ahora);
    a.append(el('span', `estado ${e.clase}`, t(e.clave, e.vars)));
    if (d.ema === 0n) a.append(el('p', 'sub', t('estado.sinIniciarNota')));
    const dl = el('dl', 'datos');
    filas(dl, [
      [t('oraculo.precio'), d.precio > 0n ? usd(d.precio) : '—'],
      [t('oraculo.ema'), d.ema > 0n ? usd(d.ema) : '—'],
      [t('oraculo.desviacion'), d.precio > 0n && d.ema > 0n ? pctWad(d.desviacion) : '—'],
    ]);
    a.append(dl);
    const ul = el('ul', 'fuentes');
    for (const f of d.fuentes) {
      const edad = ahora - f.fecha;
      const viejo = f.precio === 0n || edad > d.maxEdad;
      const li = el('li', viejo ? 'viejo' : null);
      const precio = f.precio > 0n ? usd(f.precio) : t('oraculo.sinPrecio');
      const cuando = f.fecha > 0 ? ` · ${t('oraculo.hace', { t: duracion(edad) })}${viejo ? ` (${t('oraculo.viejo')})` : ''}` : '';
      li.append(el('span', null, t(`fuente.${f.tipo}`)), el('span', null, `${precio}${cuando}`));
      ul.append(li);
    }
    a.append(el('h3', 'sub', t('oraculo.fuentes')), ul);
    const logs = (est.eventosOraculo.get(m.valor) || []).map((l) => ({ l, texto: textoEventoOraculo(l) })).filter((x) => x.texto);
    if (logs.length) {
      const lista = el('ul', 'fuentes');
      for (const { l, texto } of logs.slice(0, 2)) {
        const li = el('li');
        li.append(el('span', null, texto), el('span', 'sub', l.ts ? fechaHora(l.ts) : ''));
        lista.append(li);
      }
      a.append(el('h3', 'sub', t('ev.ultimos')), lista);
    }
    a.append(enlace(`${CFG.explorador}/address/${m.oraculo.evm}`, t('comun.verHashscan')));
    co.append(a);
  }
  co.append(el('p', 'sub pie-rejilla', t('comun.actualizado', { h: hora(est.hora) })));
}

function pintarSubastas() {
  const co = caja('lista-subastas');
  vaciar(co);
  if (!est.eventosLeidos && !est.error) {
    co.append(el('li', 'cargando', t('nav.cargando')));
    return;
  }
  if (est.error && !est.eventos.length) co.append(el('li', 'error', t('comun.error')));
  else if (!est.eventos.length) co.append(el('li', 'vacio', t('comun.vacio')));
  for (const ev of est.eventos.slice(0, 8)) {
    const li = el('li');
    li.append(el('span', 'cuando', fechaHora(ev.ts)), el('span', null, `${ev.texto()} `));
    li.append(enlace(`${CFG.explorador}/tx/${ev.tx}`, t('comun.verHashscan')));
    co.append(li);
  }
}

function aplicarIdioma() {
  document.documentElement.lang = idioma;
  for (const n of document.querySelectorAll('[data-t]')) n.textContent = t(n.getAttribute('data-t'));
  for (const n of document.querySelectorAll('[data-num]')) n.textContent = nfMax(0).format(Number(n.getAttribute('data-num')));
  for (const n of document.querySelectorAll('[data-cfg]')) {
    const k = n.getAttribute('data-cfg');
    if (k === 'mercados') n.textContent = String(CFG.mercados.length);
  }
  const bi = caja('idioma');
  vaciar(bi);
  bi.append(el('span', 'largo', idioma === 'es' ? 'English' : 'Español'), el('span', 'corto', idioma === 'es' ? 'EN' : 'ES'));
  pintar();
}

/* ARRANQUE */

function arrancar() {
  caja('cartera-cab').addEventListener('click', () => {
    irA('cartera');
    if (!est.usuario && !est.conectando) empezarConexion();
  });
  window.addEventListener('hashchange', () => aplicarVista());
  aplicarVista(Boolean(location.hash));
  caja('ventana').addEventListener('click', (e) => {
    if (e.target === caja('ventana')) cerrarVentana();
  });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && est.ventana) cerrarVentana();
  });
  caja('idioma').addEventListener('click', () => {
    idioma = idioma === 'es' ? 'en' : 'es';
    try {
      localStorage.setItem('h10x.lang', idioma);
    } catch {
      /* sin almacenamiento */
    }
    aplicarIdioma();
  });
  arrancado = true;
  const codigo = caja('pie-codigo');
  if (codigo) codigo.href = `${CFG.sourcify}/${CFG.morpho.evm}`;
  window.dispatchEvent(new Event('eip6963:requestProvider'));
  aplicarIdioma();
  actualizarGlobal();
  // Si el usuario ya conectó antes, se recupera la sesión sin abrir la wallet (eth_accounts).
  let recordado = null;
  try {
    recordado = localStorage.getItem(CLAVE_CARTERA);
  } catch {
    /* sin almacenamiento */
  }
  if (recordado) {
    setTimeout(() => {
      const w = wallets().find((x) => x.id === recordado);
      if (w) conectarCon(w, true);
      else recordarConexion(null);
    }, 400);
  }
  setInterval(() => {
    if (document.visibilityState === 'visible' && !est.operando) actualizarGlobal();
  }, REFRESCO_GLOBAL_MS);
  setInterval(() => {
    if (document.visibilityState === 'visible' && !est.operando && cartera.cuenta) actualizarUsuario();
  }, REFRESCO_USUARIO_MS);
}

if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', arrancar);
else arrancar();
