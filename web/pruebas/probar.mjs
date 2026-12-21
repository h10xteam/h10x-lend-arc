// Prueba de la web de Arc (harc-web) en Chrome con Playwright: la web servida con la CSP real de lendingarc.caddy, el
// RPC de Arc testnet y SODAX simulados (page.route) y una wallet EIP-6963 simulada que registra lo que se le pide.
import { strict as assert } from 'node:assert';
import { createServer } from 'node:http';
import { readFileSync, existsSync, statSync, mkdirSync } from 'node:fs';
import { dirname, join, extname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const AQUI = dirname(fileURLToPath(import.meta.url));
const SITIO = join(AQUI, '..', 'sitio');
const CADDY = readFileSync(join(AQUI, '..', 'lendingarc.caddy'), 'utf8');
const CSP = CADDY.match(/Content-Security-Policy "([^"]+)"/)[1];
const CFG = (await import(`${SITIO}/config.js`)).CFG;
const CAPTURAS = join(AQUI, 'capturas');
mkdirSync(CAPTURAS, { recursive: true });

/* Servidor estático con las cabeceras de Caddy */
const TIPOS = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.woff2': 'font/woff2', '.txt': 'text/plain' };
const servidor = createServer((req, res) => {
  let ruta = decodeURIComponent(new URL(req.url, 'http://x').pathname);
  if (ruta === '/') ruta = '/index.html';
  const f = join(SITIO, ruta);
  if (!f.startsWith(SITIO) || !existsSync(f) || statSync(f).isDirectory()) {
    res.writeHead(404);
    return res.end();
  }
  res.writeHead(200, { 'content-type': TIPOS[extname(f)] || 'application/octet-stream', 'content-security-policy': CSP, 'x-content-type-options': 'nosniff' });
  res.end(readFileSync(f));
});
await new Promise((r) => servidor.listen(0, '127.0.0.1', r));
const URL_WEB = `http://127.0.0.1:${servidor.address().port}/`;

/* Cadena simulada */
const W = (x) => BigInt(x).toString(16).padStart(64, '0');
const D = (a) => a.replace(/^0x/, '').toLowerCase().padStart(64, '0');
const palabras = (hex) => {
  const h = hex.replace(/^0x/, '');
  return Array.from({ length: Math.floor(h.length / 64) }, (_, i) => BigInt('0x' + h.slice(i * 64, i * 64 + 64)));
};
const dirDe = (w) => '0x' + w.toString(16).padStart(40, '0');
const E18 = 10n ** 18n;
const CUENTA = '0x1111111111111111111111111111111111111111';
const ahora = () => Math.floor(Date.now() / 1000);
const PRECIOS = [180, 250, 480, 190, 230, 640, 420, 155, 690, 610, 400];

const st = {
  bloque: 78_400_000,
  usdc: 50_000_000n, // 50 USDC (6 decimales)
  tokens: new Map(CFG.mercados.map((m) => [m.garantia.evm, 0n])),
  pos: CFG.mercados.map(() => ({ partes: 0n, garantia: 0n, autorizado: false })),
  mercado: CFG.mercados.map((m) => ({ supply: m.valor === 'NVDA' ? 5_000_000_000n : 1_000_000n, borrow: 0n, borrowShares: 0n })),
  garantiaMorpho: new Map(CFG.mercados.map((m) => [m.garantia.evm, 0n])),
  grifo: new Map(CFG.mercados.map((m) => [m.garantia.evm, 0])),
  cerrado: new Set(['TSLA']),
  revertirBorrow: false,
  lotes: true,
  escudo: new Map(),
  cctp: [],
  enviadas: [],
  llamadas: [],
};
const idx = (token) => CFG.mercados.findIndex((m) => m.garantia.evm === token);
const idxMercado = (id) => CFG.mercados.findIndex((m) => m.id === id);
const errorString = (s) => '0x08c379a0' + W(32) + W(s.length) + Buffer.from(s).toString('hex').padEnd(64, '0');

function lente(sel, args) {
  if (sel === '0xbbd4d7f4') {
    const d = [];
    CFG.mercados.forEach((m, k) => {
      // v0.4: los mercados en EURC tienen el precio de su acción en euros (1 EUR = 1,08 $).
      // v0.6: el mercado de demostración, a 10 $ con su única fuente (la manual).
      const p = m.demo ? 10n * E18 : k < PRECIOS.length ? BigInt(PRECIOS[k]) * E18 : (BigInt(PRECIOS[CFG.mercados.findIndex((x) => x.valor === m.accion)]) * E18 * 100n) / 108n;
      const cerrado = st.cerrado.has(m.accion);
      const x = Array(27).fill(0n);
      x[0] = st.mercado[k].supply;
      x[1] = st.mercado[k].supply * 1_000_000n;
      x[2] = st.mercado[k].borrow;
      x[3] = st.mercado[k].borrowShares;
      x[4] = BigInt(ahora());
      x[6] = 1_000_000_000n; // ~3,2 % al año
      x[7] = 1n;
      x[8] = p;
      x[9] = cerrado ? 1n : 0n;
      x[12] = p;
      x[13] = E18;
      x[17] = 5n * 10n ** 16n;
      x[18] = 45n * 10n ** 16n;
      x[19] = 900n;
      x[20] = m.demo ? 1n : 2n;
      x[21] = p;
      x[22] = BigInt(ahora() - (cerrado ? 7200 : 60));
      x[23] = (p * 1001n) / 1000n;
      x[24] = BigInt(ahora() - (cerrado ? 7200 : 30));
      d.push(...x);
    });
    return d;
  }
  if (sel === '0x2832fb9c') {
    assert.equal(dirDe(args[1]), CUENTA);
    return st.pos.flatMap((p) => [p.suministro ?? 0n, p.partes, p.garantia, p.autorizado ? 1n : 0n]);
  }
  if (sel === '0x4550ebe7') {
    const n = Number(args[3]);
    const tokens = args.slice(4, 4 + n).map(dirDe);
    return tokens.flatMap((t) => [BigInt(st.grifo.get(t) ?? 0), 1_000_000n * 10n ** 8n]);
  }
  throw new Error('lente ' + sel);
}

function llamada({ to, data, from }) {
  to = to.toLowerCase();
  const sel = data.slice(0, 10);
  const args = palabras('0x' + data.slice(10));
  if (to === CFG.lente.evm) {
    const d = lente(sel, args);
    return '0x' + W(32) + W(d.length) + d.map(W).join('');
  }
  if (sel === '0x70a08231') {
    const quien = dirDe(args[0]);
    if (to === CFG.prestamo.evm) return '0x' + W(quien === CUENTA ? st.usdc : 0n);
    if (quien === CFG.morpho.evm) return '0x' + W(st.garantiaMorpho.get(to) ?? 0n);
    return '0x' + W(quien === CUENTA ? st.tokens.get(to) ?? 0n : 0n);
  }
  // v0.4: EscudoH10X.estado y el euro
  if (CFG.escudo && to === CFG.escudo.evm && sel === '0xab2a2f1a') {
    const k = CFG.mercados.findIndex((m) => m.prestamo.evm === dirDe(args[1]) && m.garantia.evm === dirDe(args[2]) && m.oraculo.evm === dirDe(args[3]));
    const e = st.escudo.get(k) ?? { presupuesto: 0n, umbral: 0n, objetivo: 0n };
    return '0x' + [e.presupuesto, e.umbral, e.objetivo, 0n, (1n << 256n) - 1n, 1n, 0n].map(W).join('');
  }
  if (CFG.euro && to === CFG.euro.evm && sel === '0xb38f9adf') return '0x' + W(1_080_000_000_000_000_000n) + W(ahora());
  // Simulación en seco de las transacciones
  if (from && sel === '0x50d8cd4b' && st.revertirBorrow) {
    const e = new Error('execution reverted: insufficient collateral');
    e.rpc = { code: 3, message: 'execution reverted: insufficient collateral', data: errorString('insufficient collateral') };
    throw e;
  }
  return '0x';
}

function enviar(tx) {
  const data = tx.data;
  const sel = data.slice(0, 10);
  const a = palabras('0x' + data.slice(10));
  const to = tx.to.toLowerCase();
  st.enviadas.push({ to, sel, a, data });
  if (CFG.escudo && to === CFG.escudo.evm && sel === '0xea4120ef') {
    const k = CFG.mercados.findIndex((m) => m.prestamo.evm === dirDe(a[0]) && m.garantia.evm === dirDe(a[1]) && m.oraculo.evm === dirDe(a[2]));
    const e = st.escudo.get(k) ?? { presupuesto: 0n };
    st.escudo.set(k, { presupuesto: e.presupuesto + a[5], umbral: a[6], objetivo: a[7] });
    if (dirDe(a[0]) === CFG.prestamo.evm) st.usdc -= a[5];
  }
  if (CFG.escudo && to === CFG.escudo.evm && sel === '0x98435762') {
    const k = CFG.mercados.findIndex((m) => m.prestamo.evm === dirDe(a[0]) && m.garantia.evm === dirDe(a[1]) && m.oraculo.evm === dirDe(a[2]));
    if (dirDe(a[0]) === CFG.prestamo.evm) st.usdc += st.escudo.get(k).presupuesto;
    st.escudo.delete(k);
  }
  if (to === CFG.cctp.tokenMessenger && sel === '0x779b432d') {
    st.cctp.push(a);
    if (dirDe(a[3]) === CFG.prestamo.evm) st.usdc -= a[0];
  }
  if (to === CFG.grifo.evm && sel === '0xde42e1ac') {
    const t = dirDe(a[0]);
    st.tokens.set(t, st.tokens.get(t) + BigInt(CFG.mercados[idx(t)].garantia.grifo) * 10n ** 8n);
    st.grifo.set(t, ahora() + 86400);
  } else if (to === CFG.grifo.evm && sel === '0xdba89d1c') {
    const n = Number(a[1]);
    for (const w of a.slice(2, 2 + n)) {
      const t = dirDe(w);
      st.tokens.set(t, st.tokens.get(t) + BigInt(CFG.mercados[idx(t)].garantia.grifo) * 10n ** 8n);
      st.grifo.set(t, ahora() + 86400);
    }
  } else if (to === CFG.morpho.evm && sel === '0x238d6579') {
    const t = dirDe(a[1]);
    const k = idx(t);
    st.tokens.set(t, st.tokens.get(t) - a[5]);
    st.pos[k].garantia += a[5];
    st.garantiaMorpho.set(t, st.garantiaMorpho.get(t) + a[5]);
  } else if (to === CFG.morpho.evm && sel === '0x50d8cd4b') {
    const k = idx(dirDe(a[1]));
    st.pos[k].partes += a[5] * 1_000_000n;
    st.mercado[k].borrow += a[5];
    st.mercado[k].borrowShares += a[5] * 1_000_000n;
    st.usdc += a[5];
  } else if (to === CFG.morpho.evm && sel === '0x20b76e81') {
    const k = idx(dirDe(a[1]));
    const partes = a[6] > 0n ? a[6] : a[5] * 1_000_000n;
    const activos = (partes + 999_999n) / 1_000_000n;
    st.pos[k].partes -= partes;
    st.mercado[k].borrow -= activos;
    st.mercado[k].borrowShares -= partes;
    st.usdc -= activos;
  } else if (to === CFG.morpho.evm && (sel === '0xa99aad89' || sel === '0x5c2bea49')) {
    // v0.5.1: supply (prestar) y withdraw (retirar lo prestado), a 10^6 participaciones por unidad
    const k = CFG.mercados.findIndex((m) => m.prestamo.evm === dirDe(a[0]) && m.garantia.evm === dirDe(a[1]) && m.oraculo.evm === dirDe(a[2]));
    const partes = a[6] > 0n ? a[6] : a[5] * 1_000_000n;
    const activos = partes / 1_000_000n;
    const signo = sel === '0xa99aad89' ? 1n : -1n;
    st.pos[k].suministro = (st.pos[k].suministro ?? 0n) + signo * partes;
    st.mercado[k].supply += signo * activos;
    if (dirDe(a[0]) === CFG.prestamo.evm) st.usdc -= signo * activos;
  } else if (to === CFG.morpho.evm && sel === '0xeecea000') {
    const k = CFG.mercados.findIndex((m) => m.preliq.evm === dirDe(a[0]));
    st.pos[k].autorizado = a[1] === 1n;
  }
  return '0x' + (st.enviadas.length.toString(16) + 'ab').padStart(64, '0');
}

const TOPIC_ACTUALIZADO = '0x3c1ac7c1fe7237ae9dd2379e729f7ee7b0c30aa88e8481d7b1012a9ca99c8d06';
const TOPIC_SUBASTADA = '0x1aad0ba12da79bedc84f2d5dc54eca31c337007ec1e8b178ed4b9c6ce75cd28c';
function logs({ address }) {
  const dirs = new Set(address.map((x) => x.toLowerCase()));
  const out = [];
  if (dirs.has(CFG.mercados[0].oraculo.evm)) {
    out.push({ address: CFG.mercados[0].oraculo.evm, topics: [TOPIC_ACTUALIZADO], data: '0x' + W(180n * E18) + W(179n * E18), blockNumber: '0x' + (st.bloque - 100).toString(16), transactionHash: '0x' + 'cc'.repeat(32) });
  }
  if (dirs.has(CFG.liquidador.evm)) {
    out.push({ address: CFG.liquidador.evm, topics: [TOPIC_SUBASTADA, CFG.mercados[1].id], data: '0x' + W(2n * 10n ** 16n) + W(0) + W(0) + W(0) + W(12_345_678n), blockNumber: '0x' + (st.bloque - 5000).toString(16), transactionHash: '0x' + 'dd'.repeat(32) });
  }
  return out;
}

function responder(q) {
  st.llamadas.push(q.method);
  const r = (result) => ({ jsonrpc: '2.0', id: q.id, result });
  try {
    switch (q.method) {
      case 'eth_chainId':
        return r('0x4cef52');
      case 'eth_blockNumber':
        return r('0x' + st.bloque.toString(16));
      case 'eth_getBlockByNumber':
        return r({ number: q.params[0] === 'latest' ? '0x' + st.bloque.toString(16) : q.params[0], timestamp: '0x' + (ahora() - 300).toString(16) });
      case 'eth_getBalance':
        return r('0x' + (st.usdc * 10n ** 12n).toString(16));
      case 'eth_call':
        return r(llamada(q.params[0]));
      case 'eth_getLogs':
        return r(logs(q.params[0]));
      case 'eth_getTransactionReceipt':
        return r({ status: '0x1', blockNumber: '0x' + st.bloque.toString(16), transactionHash: q.params[0] });
      default:
        return { jsonrpc: '2.0', id: q.id, error: { code: -32601, message: 'no simulado ' + q.method } };
    }
  } catch (e) {
    return { jsonrpc: '2.0', id: q.id, error: e.rpc ?? { code: -32000, message: e.message } };
  }
}

/* Wallet simulada (EIP-6963) */
const WALLET = `(() => {
  let chainId = '0x1';
  const cuenta = '${CUENTA}';
  const oyentes = {};
  const emitir = (ev, x) => (oyentes[ev] || []).forEach((f) => f(x));
  window.__llamadasWallet = [];
  const provider = {
    async request({ method, params }) {
      window.__llamadasWallet.push(method);
      switch (method) {
        case 'eth_requestAccounts': return [cuenta];
        case 'eth_accounts': return localStorage.getItem('h10x.arc.cartera') ? [cuenta] : [];
        case 'eth_chainId': return chainId;
        case 'wallet_switchEthereumChain':
          if (!window.__redAnadida) { const e = new Error('Unrecognized chain ID'); e.code = 4902; throw e; }
          chainId = params[0].chainId; emitir('chainChanged', chainId); return null;
        case 'wallet_addEthereumChain':
          window.__redAnadida = params[0]; chainId = params[0].chainId; emitir('chainChanged', chainId); return null;
        case 'eth_sendTransaction':
          if (window.__rechazar) { const e = new Error('User rejected the request.'); e.code = 4001; throw e; }
          if (window.__sinPermiso) { window.__sinPermiso = false; const e = new Error('Invalid parameters: must provide an Ethereum address.'); e.code = -32602; throw e; }
          window.__txs = (window.__txs || 0) + 1;
          return window.__enviarTx(params[0]);
        case 'wallet_revokePermissions': return null;
        default: throw new Error('no soportado ' + method);
      }
    },
    on(ev, f) { (oyentes[ev] ||= []).push(f); },
    removeListener(ev, f) { oyentes[ev] = (oyentes[ev] || []).filter((x) => x !== f); },
  };
  const info = Object.freeze({ uuid: 'prueba-1', name: 'Cartera de prueba', icon: 'data:image/svg+xml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciIHZpZXdCb3g9IjAgMCAxIDEiPjxyZWN0IHdpZHRoPSIxIiBoZWlnaHQ9IjEiIGZpbGw9IiM2NmRmOWMiLz48L3N2Zz4=', rdns: 'xyz.h10x.prueba' });
  window.addEventListener('eip6963:requestProvider', () => window.dispatchEvent(new CustomEvent('eip6963:announceProvider', { detail: Object.freeze({ info, provider }) })));
})();`;
const WC_FALSO = `
export async function crear(o) {
  window.__wc = { creado: o, pedidos: [] };
  let conectado = !!localStorage.getItem('prueba.wc');
  const cuenta = '${CUENTA}';
  return {
    esWalletConnect: true,
    nombreWallet: () => 'MetaMask',
    enlaceWallet: () => 'https://metamask.app.link',
    async request({ method, params }) {
      window.__wc.pedidos.push(method);
      if (method === 'eth_requestAccounts') { await new Promise((r) => setTimeout(r, 300)); conectado = true; localStorage.setItem('prueba.wc', '1'); return [cuenta]; }
      if (method === 'eth_accounts') return conectado ? [cuenta] : [];
      if (method === 'eth_chainId') return '0x4cef52';
      if (method === 'wallet_revokePermissions') { conectado = false; localStorage.removeItem('prueba.wc'); return null; }
      if (method === 'eth_sendTransaction') { await new Promise((r) => setTimeout(r, 1500)); return window.__enviarTx(params[0]); }
      throw Object.assign(new Error('no soportado'), { code: 4200 });
    },
    on() {}, removeListener() {},
  };
}`;
const PASSKEY_FALSO = `
export async function crear(o) {
  window.__pk = { creado: o, lotes: [] };
  const cuenta = '${CUENTA}';
  let dentro = !!localStorage.getItem('h10x.arc.passkey');
  return {
    esPasskey: true,
    nombreWallet: () => 'Passkey',
    async request({ method, params }) {
      if (method === 'eth_requestAccounts') { dentro = true; localStorage.setItem('h10x.arc.passkey', JSON.stringify({ id: 'x', publicKey: '0x01' })); window.__pk.modo = o.modo; return [cuenta]; }
      if (method === 'eth_accounts') return dentro ? [cuenta] : [];
      if (method === 'eth_chainId') return '0x4cef52';
      if (method === 'wallet_switchEthereumChain' || method === 'wallet_addEthereumChain') return null;
      if (method === 'eth_sendTransaction') return window.__enviarTx(params[0]);
      if (method === 'wallet_revokePermissions') { dentro = false; localStorage.removeItem('h10x.arc.passkey'); return null; }
      throw Object.assign(new Error('no soportado ' + method), { code: 4200 });
    },
    async enviarLote(llamadas) { window.__pk.lotes.push(llamadas.length); let h; for (const l of llamadas) h = await window.__enviarTx({ from: cuenta, ...l }); return h; },
    on() {}, removeListener() {},
  };
}`;
const VIGILAR_CSP = `window.__csp = []; document.addEventListener('securitypolicyviolation', (e) => window.__csp.push(e.violatedDirective + ' ' + e.blockedURI));`;

const navegador = await chromium.launch({ executablePath: process.env.CHROME || '/usr/bin/google-chrome', args: ['--no-sandbox'] });
const errores = [];

async function pagina({ ancho = 1280, alto = 900, wallet = true, contexto } = {}) {
  const ctx = contexto ?? (await navegador.newContext({ viewport: { width: ancho, height: alto } }));
  const page = await ctx.newPage();
  page.on('console', (m) => {
    if (m.type() === 'error') errores.push(`consola: ${m.text()}`);
  });
  page.on('pageerror', (e) => errores.push(`página: ${e.message}`));
  await page.addInitScript(VIGILAR_CSP);
  if (wallet) await page.addInitScript(WALLET);
  await page.exposeFunction('__enviarTx', (tx) => enviar(tx));
  await page.route('https://rpc.testnet.arc.io/**', async (route) => {
    const q = JSON.parse(route.request().postData());
    if (Array.isArray(q) && !st.lotes) return route.fulfill({ status: 200, headers: { 'access-control-allow-origin': '*' }, contentType: 'application/json', body: JSON.stringify({ jsonrpc: '2.0', id: null, error: { code: -32600, message: 'batch not supported' } }) });
    let cuerpo = Array.isArray(q) ? q.map(responder) : responder(q);
    if (Array.isArray(q) && st.fallarNvdaEnLote) {
      cuerpo = cuerpo.map((r, i) => (q[i].method === 'eth_call' && q[i].params[0].to?.toLowerCase() === CFG.mercados[0].garantia.evm && q[i].params[0].data.endsWith(D(CUENTA)) ? { jsonrpc: '2.0', id: r.id, error: { code: -32005, message: 'rate limit' } } : r));
    }
    await route.fulfill({ status: 200, headers: { 'access-control-allow-origin': '*' }, contentType: 'application/json', body: JSON.stringify(cuerpo) });
  });
  await page.route(/\/cartera\.js\?v=4$/, (route) => route.fulfill({ status: 200, contentType: 'text/javascript', body: WC_FALSO }));
  await page.route(/\/passkey\.js\?v=\d+$/, (route) => route.fulfill({ status: 200, contentType: 'text/javascript', body: PASSKEY_FALSO }));
  const json = (cuerpo) => ({ status: 200, headers: { 'access-control-allow-origin': '*' }, contentType: 'application/json', body: JSON.stringify(cuerpo) });
  await page.route('https://iris-api-sandbox.circle.com/**', (route) => {
    const u = new URL(route.request().url());
    if (u.pathname.startsWith('/v2/burn/USDC/fees/')) return route.fulfill(json([{ finalityThreshold: 1000, minimumFee: 1.3, forwardFee: { low: 56035, med: 57543, high: 59052 } }, { finalityThreshold: 2000, minimumFee: 0, forwardFee: { low: 56035, med: 57543, high: 59052 } }]));
    if (u.pathname.startsWith('/v2/messages/')) return route.fulfill(json({ messages: [{ status: 'complete', forwardTxHash: '0x' + 'f0'.repeat(32) }] }));
    return route.fulfill({ status: 404, body: '' });
  });
  await page.route('https://sepolia.base.org/**', (route) => {
    const q = JSON.parse(route.request().postData());
    const r = q.method === 'eth_call' ? '0x' + W(100_000_000n) : q.method === 'eth_getTransactionReceipt' ? { status: '0x1', transactionHash: q.params[0] } : null;
    return route.fulfill(json({ jsonrpc: '2.0', id: q.id, result: r }));
  });
  await page.route('https://api.sodax.com/**', (route) =>
    route.fulfill({ status: 200, headers: { 'access-control-allow-origin': '*' }, contentType: 'application/json', body: JSON.stringify({ candles: [{ timestamp: ahora() - 120, close: '421.50' }] }) }),
  );
  await page.goto(URL_WEB);
  return { page, ctx };
}
const texto = (page, sel) => page.locator(sel).innerText();
/** v0.5: cambia de vista con la barra de navegación (la de arriba en escritorio, la de abajo en el móvil). */
async function ir(page, v) {
  const ancho = page.viewportSize()?.width ?? 1280;
  await page.locator(`${ancho <= 900 ? '.nav-movil' : '.nav-escritorio'} a[data-vista-link="${v}"]`).click();
  await page.waitForFunction((x) => document.body.dataset.vista === x, v);
}
async function esperarTexto(page, t, ms = 15_000) {
  try {
    await page.getByText(t, { exact: false }).first().waitFor({ timeout: ms });
  } catch (e) {
    const avisos = await page.locator('.aviso').allInnerTexts().catch(() => []);
    throw new Error(`no aparece «${t}». Avisos: ${JSON.stringify(avisos)}`);
  }
}

/* 1. Sin wallet */
{
  const { page, ctx } = await pagina({ wallet: false });
  // v0.5: se abre en Inicio, con la guía y la invitación a crear la cuenta con Face ID.
  await esperarTexto(page, 'Get started in 4 steps');
  assert.equal(await page.evaluate(() => document.body.dataset.vista), 'inicio');
  assert.ok(await page.locator('#guia button', { hasText: 'Create account with Face ID (passkey)' }).isVisible());
  assert.equal(await page.locator('#mercados').isVisible(), false);
  await page.screenshot({ path: `${CAPTURAS}/1-inicio.png`, fullPage: false });
  await ir(page, 'mercados');
  await page.locator('#mk-lista .mk-tarjeta').first().waitFor();
  assert.equal(await page.locator('#mk-lista .mk-tarjeta').count(), CFG.mercados.length);
  await page.locator('#oraculos article').first().waitFor();
  assert.equal(await page.locator('#oraculos article').count(), CFG.mercados.length);
  await esperarTexto(page, 'Price $180.00, moving average $179.00.');
  const oraculos = await texto(page, '#oraculos');
  assert.match(oraculos, /NVDA\/USDC · H10X Oracle/);
  assert.match(oraculos, /Price \$180\.00, moving average \$179\.00\./); // evento con la hora de su bloque
  assert.match(oraculos, /TSLA[\s\S]*Market closed: no recent prices/);
  await page.locator('#lista-subastas li').first().waitFor();
  assert.match(await texto(page, '#lista-subastas'), /tAAPL\/USDC: auction after a sharp drop; the winner accepted a 2\.00% bonus/);
  assert.match(await texto(page, '#mk-resumen'), new RegExp(`${CFG.mercados.length} isolated markets on Arc testnet`));
  // Sin wallet en el navegador (Safari del móvil): passkey (v0.4) o WalletConnect, sin salir de la página.
  await page.locator('#cartera-cab').click();
  await esperarTexto(page, 'Choose your wallet:');
  assert.equal(await page.locator('#app .acciones button').count(), 3);
  await page.locator('#app button', { hasText: 'WalletConnect (mobile app or QR)' }).click();
  await esperarTexto(page, 'Account 0x1111…1111');
  const wc = await page.evaluate(() => window.__wc);
  assert.equal(wc.creado.projectId, CFG.reownProjectId);
  assert.equal(wc.creado.chainId, 5042002);
  assert.equal(wc.creado.rpc, 'https://rpc.testnet.arc.io');
  // Pedir al grifo desde abajo de la página: el aviso fijo se ve, con el enlace para abrir MetaMask y confirmar.
  const filaNvda = page.locator('.tarjeta.grifo li', { hasText: 'tNVDA' });
  await filaNvda.scrollIntoViewIfNeeded();
  await filaNvda.getByRole('button', { name: 'Get 5' }).click();
  await esperarTexto(page, 'Confirm in your wallet: get 5 tNVDA from the faucet (1/1)');
  assert.equal(await page.locator('#toast').isVisible(), true);
  assert.equal(await page.locator('#toast a', { hasText: 'Open MetaMask to confirm' }).getAttribute('href'), 'https://metamask.app.link');
  const caja = await page.locator('#toast').boundingBox();
  assert.ok(caja.y + caja.height <= 900 && caja.y > 450, 'el aviso tiene que estar abajo, a la vista');
  await esperarTexto(page, 'Done: get 5 tNVDA from the faucet.');
  assert.equal(st.enviadas.at(-1).data, '0xde42e1ac' + D(CFG.mercados[0].garantia.evm));
  await page.screenshot({ path: `${CAPTURAS}/5-walletconnect-aviso.png` });
  await page.locator('#toast .cerrar').click();
  assert.equal(await page.locator('#toast').isVisible(), false);
  await page.reload();
  await esperarTexto(page, 'Account 0x1111…1111'); // la sesión de WalletConnect se recupera sola
  await page.getByRole('button', { name: 'Disconnect' }).click();
  await esperarTexto(page, 'No wallet in this browser');
  assert.match(await page.locator('#app a', { hasText: 'Open in the MetaMask browser' }).getAttribute('href'), /^https:\/\/metamask\.app\.link\/dapp\/127\.0\.0\.1:\d+\/$/);
  st.tokens.set(CFG.mercados[0].garantia.evm, 0n);
  st.grifo.set(CFG.mercados[0].garantia.evm, 0);
  assert.equal(await page.locator('#pie-codigo').getAttribute('href'), `https://repo.sourcify.dev/5042002/${CFG.morpho.evm}`);
  await page.screenshot({ path: `${CAPTURAS}/1-sin-wallet.png`, fullPage: false });
  // Las anclas de antes siguen funcionando: #oraculo abre Mercados y baja hasta el oráculo.
  await page.evaluate(() => (location.hash = 'oraculo'));
  await page.waitForFunction(() => document.body.dataset.vista === 'mercados');
  assert.deepEqual(await page.evaluate(() => window.__csp), []);
  await ctx.close();
  console.log('✓ sin wallet en el navegador: 11 mercados, 11 oráculos con su evento, subasta; WalletConnect sin salir de la página, aviso fijo abajo con «Open MetaMask», sesión recuperada; sin bloqueos de la CSP');
}

/* 1 bis. RPC sin lotes */
{
  st.lotes = false;
  const { page, ctx } = await pagina({ wallet: false });
  await ir(page, 'mercados');
  await page.locator('#mk-lista .mk-tarjeta').first().waitFor();
  await page.locator('.mk-tarjeta[data-valor="NVDA"] .mk-ver').click();
  await esperarTexto(page, 'Chainlink (Arbitrum)');
  // v0.6.1: selector de red en la cabecera (Hedera lleva a lend.h10xindex.xyz sin volver a preguntar).
  assert.equal(await page.locator('.barra .redes a.red').getAttribute('href'), 'https://lend.h10xindex.xyz/?red=hedera');
  assert.equal(await page.locator('.barra .redes .red.activa').innerText(), 'Arc');
  if (CFG.mercados.some((m) => m.demo)) {
    // v0.6: el mercado de demostración, con su etiqueta, su fuente manual y el keeper; sin grifo.
    const demo = page.locator('.mk-tarjeta[data-valor="DEMO"]');
    assert.match(await demo.locator('.mk-etiqueta.mk-demo').innerText(), /Demo · manual price/);
    await demo.locator('.mk-ver').click();
    await esperarTexto(page, 'Manual price (demo)');
    assert.match(await demo.innerText(), /Liquidation keeper: 0xeeee…eeee/);
    assert.equal(await demo.locator('a', { hasText: '0xeeee…eeee' }).getAttribute('href'), `${CFG.explorador}/address/${CFG.keeper.evm}`);
    await page.screenshot({ path: 'capturas/11-demo.png' });
    console.log('✓ mercado de demostración: etiqueta, fuente manual y keeper');
  }
  await ctx.close();
  st.lotes = true;
  console.log('✓ un RPC que no acepta lotes: la web pide una a una y funciona');
}

/* 2. Con wallet: conectar, cambiar de red, grifo, depositar, pedir, protección, devolver */
const ctx = await navegador.newContext({ viewport: { width: 1280, height: 900 } });
let { page } = await pagina({ contexto: ctx });
await esperarTexto(page, 'Get started in 4 steps');
await page.locator('#cartera-cab').click();
assert.equal(await page.evaluate(() => document.body.dataset.vista), 'cartera');
// Con una wallet en el navegador hay dos opciones: ella y WalletConnect.
await esperarTexto(page, 'Choose your wallet:');
assert.equal(await page.locator('#app .acciones button').count(), 4); // passkey (nueva y entrar), la wallet y WalletConnect
assert.ok(await page.locator('#app button', { hasText: 'WalletConnect (mobile app or QR)' }).isVisible());
await page.locator('#app button', { hasText: 'Cartera de prueba' }).click();
await esperarTexto(page, 'Account 0x1111…1111');
const red = await page.evaluate(() => window.__redAnadida);
assert.equal(red.chainId, '0x4cef52');
assert.deepEqual(red.nativeCurrency, { name: 'USDC', symbol: 'USDC', decimals: 18 });
assert.deepEqual(red.rpcUrls, ['https://rpc.testnet.arc.io']);
assert.match(await texto(page, '#app'), /50 USDC \(it also pays the fees\)/);
assert.match(await texto(page, '.tarjeta.grifo'), /USDC\s*You have 50/);
assert.match(await page.locator('#cartera-cab').innerText(), /0x1111…1111/);
// v0.5: «Mi cartera» con la dirección completa, sin posiciones todavía; la guía va por el paso 2.
assert.ok(await page.locator('.direccion-completa code', { hasText: CUENTA }).isVisible());
assert.match(await texto(page, '.posiciones'), /No positions yet/);
assert.match(await page.locator('#guia').textContent(), /1 of 4 done/);
console.log('✓ conectar: una sola wallet, añade Arc testnet (USDC de 18 decimales como moneda) y cambia a ella');

// Grifo: una acción y luego las demás de golpe
const grifo = page.locator('.tarjeta.grifo');
assert.equal(await grifo.locator('a', { hasText: 'Circle faucet' }).first().getAttribute('href'), 'https://faucet.circle.com');
await grifo.locator('li', { hasText: 'tNVDA' }).getByRole('button', { name: 'Get 5' }).click();
await esperarTexto(page, 'Done: get 5 tNVDA from the faucet.');
let tx = st.enviadas.at(-1);
assert.equal(tx.to, CFG.grifo.evm);
assert.equal(tx.data, '0xde42e1ac' + D(CFG.mercados[0].garantia.evm));
await grifo.getByRole('button', { name: /Get all 10/ }).click();
await esperarTexto(page, 'Done: get 3 tAAPL');
tx = st.enviadas.at(-1);
assert.equal(tx.sel, '0xdba89d1c');
assert.equal(tx.a[0], 32n);
assert.equal(tx.a[1], 10n);
assert.deepEqual(tx.a.slice(2).map(dirDe), [...new Set(CFG.mercados.filter((m) => !m.demo).map((m) => m.garantia.evm))].slice(1));
assert.match(await grifo.innerText(), /tNVDA\s*You have 5/);
st.fallarNvdaEnLote = true;
await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
await page.waitForTimeout(31_000); // un refresco de la cuenta con el saldo de tNVDA fallando dentro del lote
assert.match(await grifo.innerText(), /tNVDA\s*You have 5/);
st.fallarNvdaEnLote = false;
assert.ok(!(await grifo.innerText()).includes('tDEMO'), 'el grifo no reparte tDEMO');
console.log('✓ grifo: pedir(tNVDA) y pedirVarios con las otras 10, con los saldos nuevos');

// Depositar 2 tNVDA
await ir(page, 'mercados');
const tarjeta = page.locator('.mk-tarjeta[data-valor="NVDA"]');
await tarjeta.locator('.mk-ver').click();
await tarjeta.getByRole('button', { name: 'Deposit collateral' }).click();
const ventana = page.locator('#ventana .ventana');
await ventana.locator('input.campo').fill('2');
await ventana.locator('.acciones').getByRole('button', { name: 'Deposit' }).click();
await esperarTexto(page, 'Done: deposit 2 tNVDA.');
const [aprobar, depositar] = st.enviadas.slice(-2);
const m0 = CFG.mercados[0];
assert.equal(aprobar.to, m0.garantia.evm);
assert.equal(aprobar.data, '0x095ea7b3' + D(CFG.morpho.evm) + W(2n * 10n ** 8n));
assert.equal(depositar.to, CFG.morpho.evm);
assert.equal(
  depositar.data,
  '0x238d6579' + D(CFG.prestamo.evm) + D(m0.garantia.evm) + D(m0.oraculo.evm) + D(CFG.irm) + W(m0.lltv) + W(2n * 10n ** 8n) + D(CUENTA) + W(256) + W(0),
);
console.log('✓ depositar 2 tNVDA: approve exacto a Morpho y supplyCollateral con la tupla del mercado (ABI comprobada palabra a palabra)');

// Pedir: de más (aviso en la página), rechazo simulado por la red y 100 USDC
await ventana.getByRole('tab', { name: 'Borrow' }).click();
await ventana.locator('input.campo').fill('300');
const antes = st.enviadas.length;
await ventana.locator('.acciones').getByRole('button', { name: 'Borrow' }).click();
await esperarTexto(page, 'That would take your loan above the limit (max 225 USDC).');
st.revertirBorrow = true;
await ventana.locator('input.campo').fill('10');
await ventana.locator('.acciones').getByRole('button', { name: 'Borrow' }).click();
await esperarTexto(page, 'It did not go through: not enough collateral for that.');
assert.equal(st.enviadas.length, antes);
st.revertirBorrow = false;
await ventana.locator('input.campo').fill('100');
assert.match(await ventana.locator('#resumen-op').innerText(), /2[.,]25/); // factor de salud después
await ventana.locator('.acciones').getByRole('button', { name: 'Borrow' }).click();
await esperarTexto(page, 'Done: borrow 100 USDC.');
tx = st.enviadas.at(-1);
assert.equal(tx.data, '0x50d8cd4b' + D(CFG.prestamo.evm) + D(m0.garantia.evm) + D(m0.oraculo.evm) + D(CFG.irm) + W(m0.lltv) + W(100_000_000n) + W(0) + D(CUENTA) + D(CUENTA));
assert.match(await page.locator('#guia').textContent(), /4 of 4 done/);
assert.match(await page.locator('.posiciones').textContent(), /NVIDIA[\s\S]*2 tNVDA[\s\S]*100 USDC[\s\S]*Limit used/);
assert.match(await page.locator('ul.actividad').textContent(), /borrow 100 USDC[\s\S]*deposit 2 tNVDA/);
console.log('✓ pedir: 300 avisa en la página (máx. 225), un rechazo de la red se explica sin abrir la wallet, y borrow(100 USDC) bien codificado');
console.log('✓ v0.5: guía 4 de 4, la posición en «Mi cartera» con su barra de uso y la actividad anotada');

// Protección
await ventana.getByRole('tab', { name: 'Protection' }).click();
await ventana.getByRole('button', { name: 'Turn on' }).click();
await esperarTexto(page, 'Done: auction pre-liquidation.');
assert.equal(st.enviadas.at(-1).data, '0xeecea000' + D(m0.preliq.evm) + W(1));
await ventana.getByRole('tab', { name: 'Protection' }).waitFor();
assert.match(await ventana.innerText(), /\bOn\b/);
console.log('✓ protección: setAuthorization(pre-liquidación de NVDA, true)');

// Rechazo en la wallet
await ventana.getByRole('tab', { name: 'Deposit' }).click();
await page.evaluate(() => (window.__rechazar = true));
await ventana.locator('input.campo').fill('1');
await ventana.locator('.acciones').getByRole('button', { name: 'Deposit' }).click();
await esperarTexto(page, 'You rejected it in the wallet.');
await page.evaluate(() => (window.__rechazar = false));
// MetaMask del móvil sin permiso para la web: se explica y se vuelve a pedir el permiso
await page.evaluate(() => (window.__sinPermiso = true));
await ventana.locator('.acciones').getByRole('button', { name: 'Deposit' }).click();
await esperarTexto(page, 'The wallet does not recognise the connected account');
await page.waitForFunction(() => window.__llamadasWallet.includes('wallet_requestPermissions'));
console.log('✓ rechazo en la wallet: se explica');

// Devolver todo
await ventana.getByRole('tab', { name: 'Repay', exact: true }).click();
await ventana.getByRole('button', { name: 'Repay all' }).click();
await esperarTexto(page, 'Done: repay 100 USDC.');
const [aprobarU, devolverTx] = st.enviadas.slice(-2);
assert.equal(aprobarU.to, CFG.prestamo.evm);
assert.equal(aprobarU.data.slice(0, 74), '0x095ea7b3' + D(CFG.morpho.evm));
assert.ok(aprobarU.a[1] >= 100_000_000n && aprobarU.a[1] <= 100_510_000n);
assert.equal(devolverTx.data, '0x20b76e81' + D(CFG.prestamo.evm) + D(m0.garantia.evm) + D(m0.oraculo.evm) + D(CFG.irm) + W(m0.lltv) + W(0) + W(100_000_000n * 1_000_000n) + D(CUENTA) + W(288) + W(0));
assert.equal(st.pos[0].partes, 0n);
console.log('✓ devolver todo: approve del USDC con un 0,5 % de margen y repay por participaciones');

// TSLA cerrado: no deja pedir y enseña el precio orientativo de SODAX
await page.keyboard.press('Escape');
const tsla = page.locator('.mk-tarjeta[data-valor="TSLA"]');
await tsla.locator('.mk-ver').click();
await tsla.getByRole('button', { name: 'Borrow' }).click();
await esperarTexto(page, 'Indicative price outside market hours: $421.50');
assert.equal(await ventana.locator('.acciones').getByRole('button', { name: 'Borrow' }).isDisabled(), true);
await page.keyboard.press('Escape');
console.log('✓ TSLA cerrado: botón de pedir desactivado y precio orientativo de SODAX');

// v0.4: mercados en EURC
const eu = page.locator('.mk-tarjeta[data-valor="NVDA-EURC"]');
assert.match(await eu.innerText(), /EURC/);
console.log('✓ mercado NVDA/EURC en la lista');

// v0.4: escudo de auto-devolución en NVDA/USDC
if (!(await tarjeta.getByRole('button', { name: 'Borrow' }).isVisible())) await tarjeta.locator('.mk-ver').click();
await tarjeta.getByRole('button', { name: 'Borrow' }).click();
await ventana.getByRole('tab', { name: 'Auto-repay' }).click();
await esperarTexto(page, 'Auto-repay shield');
const camposEscudo = ventana.locator('input.campo');
assert.equal(await camposEscudo.count(), 3);
assert.equal(await camposEscudo.nth(1).inputValue(), '1.15');
assert.equal(await camposEscudo.nth(2).inputValue(), '1.40');
await camposEscudo.nth(0).fill('10');
await ventana.getByRole('button', { name: 'Turn on auto-repay' }).click();
await esperarTexto(page, 'Done: protect tNVDA/USDC with 10 USDC.');
{
  const [ap, dep] = st.enviadas.slice(-2);
  assert.equal(ap.to, CFG.prestamo.evm);
  assert.equal(ap.data, '0x095ea7b3' + D(CFG.escudo.evm) + W(10_000_000n));
  assert.equal(dep.to, CFG.escudo.evm);
  assert.equal(dep.data, '0xea4120ef' + D(CFG.prestamo.evm) + D(m0.garantia.evm) + D(m0.oraculo.evm) + D(CFG.irm) + W(m0.lltv) + W(10_000_000n) + W(1_150_000_000_000_000_000n) + W(1_400_000_000_000_000_000n));
}
await esperarTexto(page, 'Withdraw budget');
assert.match(await ventana.innerText(), /Budget\s*10 USDC/);
await ventana.getByRole('button', { name: 'Withdraw budget' }).click();
await esperarTexto(page, 'Done: withdraw the auto-repay budget of tNVDA/USDC.');
assert.equal(st.enviadas.at(-1).data, '0x98435762' + D(CFG.prestamo.evm) + D(m0.garantia.evm) + D(m0.oraculo.evm) + D(CFG.irm) + W(m0.lltv) + 'f'.repeat(64));
await page.keyboard.press('Escape');
console.log('✓ escudo: approve exacto a EscudoH10X, depositar(mp, 10 USDC, 1,15, 1,40) y retirar todo');

// v0.5.1: prestar 10 USDC en NVDA/USDC y retirarlo todo por participaciones
if (!(await tarjeta.getByRole('button', { name: 'Lend USDC' }).isVisible())) await tarjeta.locator('.mk-ver').click();
await tarjeta.getByRole('button', { name: 'Lend USDC' }).click();
await esperarTexto(page, 'Lend USDC to this market');
await ventana.locator('input.campo').fill('10');
assert.match(await ventana.locator('#resumen-op').innerText(), /You lend\s*0 USDC\s*→\s*10 USDC/);
await ventana.locator('.acciones').getByRole('button', { name: 'Lend USDC' }).click();
await esperarTexto(page, 'Done: lend 10 USDC.');
{
  const [ap, sup] = st.enviadas.slice(-2);
  assert.equal(ap.to, CFG.prestamo.evm);
  assert.equal(ap.data, '0x095ea7b3' + D(CFG.morpho.evm) + W(10_000_000n));
  assert.equal(sup.to, CFG.morpho.evm);
  assert.equal(sup.data, '0xa99aad89' + D(CFG.prestamo.evm) + D(m0.garantia.evm) + D(m0.oraculo.evm) + D(CFG.irm) + W(m0.lltv) + W(10_000_000n) + W(0) + D(CUENTA) + W(288) + W(0));
}
assert.match(await page.locator('.posiciones').textContent(), /You lend\s*10 USDC/);
// v0.5.2: la vista «Prestar», con lo tuyo arriba y la tarjeta de NVDA primero (donde ya prestas)
await page.keyboard.press('Escape');
await ir(page, 'prestar');
await page.locator('.pv-tarjeta').first().waitFor();
assert.equal(await page.locator('.pv-tarjeta').count(), CFG.mercados.length);
assert.match(await texto(page, '#prestar-contenido .mk-resumen'), /You lend\s*\$10\.00/);
assert.equal(await page.locator('.pv-tarjeta').first().getAttribute('data-valor'), 'NVDA');
await page.locator('#prestar-contenido .chips').getByRole('button', { name: 'EURC' }).click();
assert.equal(await page.locator('.pv-tarjeta').count(), CFG.mercados.filter((m) => m.prestamo.simbolo === 'EURC').length);
await page.locator('#prestar-contenido .chips').getByRole('button', { name: 'All' }).click();
await page.locator('.pv-tarjeta[data-valor="NVDA"]').getByRole('button', { name: 'Withdraw' }).click();
await esperarTexto(page, 'You lend 10 USDC in this market.');
await ventana.getByRole('button', { name: 'Withdraw all' }).click();
await esperarTexto(page, 'Done: withdraw 10 USDC you lent.');
assert.equal(st.enviadas.at(-1).data, '0x5c2bea49' + D(CFG.prestamo.evm) + D(m0.garantia.evm) + D(m0.oraculo.evm) + D(CFG.irm) + W(m0.lltv) + W(0) + W(10_000_000n * 1_000_000n) + D(CUENTA) + D(CUENTA));
assert.equal(st.pos[0].suministro, 0n);
await page.keyboard.press('Escape');
console.log('✓ prestar: approve exacto y supply(mp, 10 USDC, 0, cuenta, ""), en «Mi cartera» y en la vista «Prestar», y withdraw de todo por participaciones');

// v0.4: CCTP, enviar desde Arc a Base Sepolia (con Forwarding Service)
await ir(page, 'puente');
const puente = page.locator('.tarjeta', { has: page.locator('h3', { hasText: 'Move USDC between chains' }) });
await puente.getByRole('button', { name: 'Send from Arc' }).click();
await puente.locator('input.campo').fill('5');
await puente.getByRole('button', { name: 'Send USDC' }).click();
await esperarTexto(page, 'Done: send 5 USDC from Arc to Base Sepolia.');
{
  const [ap, quema] = st.enviadas.slice(-2);
  const fee = 57_543n + 650n; // reenvío (med) + 1,3 pb de 5 USDC
  assert.equal(ap.data, '0x095ea7b3' + D(CFG.cctp.tokenMessenger) + W(5_000_000n + fee));
  assert.equal(quema.to, CFG.cctp.tokenMessenger);
  assert.equal(quema.data, '0x779b432d' + W(5_000_000n + fee) + W(6) + D(CUENTA) + D(CFG.prestamo.evm) + W(0) + W(fee) + W(1000) + W(256) + W(32) + '636374702d666f7277617264' + '0'.repeat(40));
}
await esperarTexto(page, 'Delivered on Base Sepolia.', 20_000);
console.log('✓ CCTP de Arc a Base Sepolia: approve + depositForBurnWithHook (dominio 6, reenvío) y entrega seguida en Iris');

// v0.4: CCTP, traer a Arc desde Base Sepolia (cambia la wallet de cadena y vuelve)
await puente.getByRole('button', { name: 'Bring to Arc' }).click();
await puente.locator('input.campo').fill('3');
await puente.getByRole('button', { name: 'Bring USDC to Arc' }).click();
await esperarTexto(page, 'Delivered on Arc.', 30_000);
{
  const quema = st.cctp.at(-1);
  assert.equal(quema[1], 26n, 'dominio de Arc');
  assert.equal(dirDe(quema[2]), CUENTA);
  assert.equal(dirDe(quema[3]), CFG.cctp.cadenas[4].usdc);
}
await ir(page, 'cartera');
await esperarTexto(page, 'Account 0x1111…1111');
console.log('✓ CCTP de Base Sepolia a Arc: cambio de red, approve y quema en origen, vuelta a Arc y entrega');

await page.screenshot({ path: `${CAPTURAS}/2-escritorio.png`, fullPage: false });

// Español
await page.locator('#idioma').click();
await esperarTexto(page, 'Cuenta 0x1111…1111');
assert.match(await texto(page, '#app'), /Grifo de Circle/);
assert.match(await texto(page, '#pruebas'), /contratos desplegados en Arc testnet/);
await page.locator('#idioma').click();
console.log('✓ español');

// Volver a la página: la wallet se recupera sola, sin abrirla
await page.reload();
await esperarTexto(page, 'Account 0x1111…1111');
const llamadasWallet = await page.evaluate(() => window.__llamadasWallet);
assert.ok(llamadasWallet.includes('eth_accounts') && !llamadasWallet.includes('eth_requestAccounts'));
console.log('✓ al volver, la wallet se recupera con eth_accounts (sin ventana)');

// Desconectar
await page.getByRole('button', { name: 'Disconnect' }).click();
await esperarTexto(page, 'Connect an EVM wallet');
await page.locator('#cartera-cab').click();
assert.equal(await page.evaluate(() => localStorage.getItem('h10x.arc.cartera')), null);
console.log('✓ desconectar');
assert.deepEqual(await page.evaluate(() => window.__csp), []);
await ctx.close();

/* 2 bis. Cuenta con passkey (Circle Modular Wallets): una sola confirmación para aprobar y depositar */
{
  const ctxP = await navegador.newContext({ viewport: { width: 1280, height: 900 } });
  const { page: pp } = await pagina({ contexto: ctxP, wallet: false });
  await pp.locator('#cartera-cab').click();
  await esperarTexto(pp, 'Choose your wallet:');
  await pp.locator('#app button', { hasText: 'Create account with Face ID (passkey)' }).click();
  await esperarTexto(pp, 'Account 0x1111…1111');
  assert.equal(await pp.evaluate(() => window.__pk.modo), 'nueva');
  assert.match(await texto(pp, '.cuenta-tarjeta'), /Passkey account · Circle Modular Wallets/);
  await ir(pp, 'mercados');
  const tn = pp.locator('.mk-tarjeta[data-valor="NVDA"]');
  await tn.locator('.mk-ver').click().catch(() => undefined);
  await tn.getByRole('button', { name: 'Deposit collateral' }).click();
  const vp = pp.locator('#ventana .ventana');
  await vp.locator('input.campo').fill('1');
  await vp.locator('.acciones').getByRole('button', { name: 'Deposit' }).click();
  await esperarTexto(pp, 'Done: deposit 1 tNVDA.');
  assert.deepEqual(await pp.evaluate(() => window.__pk.lotes), [2]);
  assert.deepEqual(await pp.evaluate(() => window.__csp), []);
  await pp.reload();
  await ir(pp, 'cartera');
  await esperarTexto(pp, 'Account 0x1111…1111');
  console.log('✓ passkey: cuenta nueva, aprobar y depositar en una sola user operation, y se recupera al volver');
  await ctxP.close();
}

/* 3. Móvil (390 px) */
{
  const ctxM = await navegador.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, deviceScaleFactor: 2 });
  const { page: pm } = await pagina({ contexto: ctxM });
  await esperarTexto(pm, 'Get started in 4 steps');
  assert.ok(await pm.locator('.nav-movil').isVisible());
  assert.equal(await pm.locator('.nav-escritorio').isVisible(), false);
  await pm.screenshot({ path: `${CAPTURAS}/3-movil-inicio.png` });
  await pm.locator('#cartera-cab').click();
  await pm.locator('#app button', { hasText: 'Cartera de prueba' }).click();
  await esperarTexto(pm, 'Account 0x1111…1111');
  assert.equal(await pm.locator('.nav-movil a.activa').getAttribute('data-vista-link'), 'cartera');
  await pm.screenshot({ path: `${CAPTURAS}/4-movil-cartera.png` });
  const anchos = {};
  for (const v of ['inicio', 'mercados', 'prestar', 'puente', 'cartera']) {
    await ir(pm, v);
    await pm.waitForTimeout(300);
    anchos[v] = await pm.evaluate(() => document.documentElement.scrollWidth);
    if (v === 'inicio') await pm.screenshot({ path: `${CAPTURAS}/5-movil-guia.png` });
    if (v === 'mercados') await pm.screenshot({ path: `${CAPTURAS}/6-movil-mercados.png` });
    if (v === 'puente') await pm.screenshot({ path: `${CAPTURAS}/7-movil-puente.png` });
    if (v === 'prestar') await pm.screenshot({ path: `${CAPTURAS}/10-movil-prestar-vista.png` });
  }
  await pm.locator('.tarjeta.grifo').scrollIntoViewIfNeeded();
  await pm.screenshot({ path: `${CAPTURAS}/8-movil-tokens.png` });
  await ir(pm, 'mercados');
  const tm = pm.locator('.mk-tarjeta[data-valor="NVDA"]');
  if (!(await tm.getByRole('button', { name: 'Lend USDC' }).isVisible())) await tm.locator('.mk-ver').click();
  await tm.getByRole('button', { name: 'Lend USDC' }).click();
  await pm.locator('#ventana .ventana input.campo').fill('10');
  await pm.screenshot({ path: `${CAPTURAS}/9-movil-prestar.png` });
  await pm.keyboard.press('Escape');
  // La barra de abajo no tapa el último botón de la página.
  const barra = await pm.locator('.nav-movil').boundingBox();
  assert.ok(barra.height < 90, `barra de abajo demasiado alta: ${barra.height}`);
  for (const [v, a] of Object.entries(anchos)) assert.ok(a <= 390, `${v} se sale de la pantalla: ${a}px`);
  assert.deepEqual(await pm.evaluate(() => window.__csp), []);
  await ctxM.close();
  console.log('✓ móvil (390 px): barra de abajo con las 5 vistas, sin desbordar en ninguna y sin bloqueos de la CSP');
}

await navegador.close();
servidor.close();
const reales = errores.filter((e) => !/Failed to load resource/.test(e));
if (reales.length) {
  console.log('Errores en la consola:\n' + reales.join('\n'));
  process.exit(1);
}
console.log(`\nTODO OK · ${st.enviadas.length} transacciones enviadas por la wallet simulada · ${st.llamadas.length} peticiones al RPC simulado`);
