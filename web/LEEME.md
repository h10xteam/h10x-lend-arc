# harc-web v0.4 · lendingarc.h10xindex.xyz

v0.4 (integraciones para el grant de Circle):
- **Cuenta con passkey** (Circle Modular Wallets): «Create account with Face ID» / «Sign in with passkey». Cuenta
  inteligente de Circle en Arc, sin MetaMask ni frase semilla, con el gas patrocinado por el paymaster de Circle. Aprobar
  y depositar van en una sola user operation (una confirmación). Módulo aparte (`passkey-src`, se compila con
  `compilar-passkey.sh` dentro de la caja de harc). La Client Key va en `generar-config.py` y solo vale para este dominio
  (en la consola de Circle: Modular Wallets → Passkey → lendingarc.h10xindex.xyz).
- **Mover USDC entre cadenas** (Circle CCTP V2 con Forwarding Service): traer USDC a Arc desde Ethereum Sepolia,
  Avalanche Fuji, OP Sepolia, Arbitrum Sepolia o Base Sepolia, o enviarlo desde Arc a ellas. Quema con
  `depositForBurnWithHook` y el hook de reenvío: Circle emite en destino sin que haya que firmar allí. La comisión la
  pide a Iris (`/v2/burn/USDC/fees`) y la llegada la sigue en `/v2/messages`.
- **Mercados en EURC** (si existe `deployments/arc-testnet-v04.json`): NVDA, AAPL, MSFT y SPY prestando EURC. Los
  resúmenes pasan EURC a dólares con el euro de la fuente del oráculo.
- **Auto-devolución** (EscudoH10X): pestaña nueva en cada mercado para dejar un presupuesto, umbral y objetivo de
  factor de salud; el agente protector devuelve deuda antes de una liquidación.
- CSP: `connect-src` admite `*.circle.com` (passkey e Iris) y los RPC públicos de las cadenas de CCTP.


v0.3 (tras la primera prueba con MetaMask por WalletConnect desde Safari: grifo, aprobar y depositar funcionan):
- **Saldos:** si el RPC público rechaza alguna lectura dentro de un lote (limita peticiones), se repite suelta; si aun así falla, se queda el último saldo leído. Antes, un saldo podía salir «—» o 0 un rato (pasó con tNVDA).
- El botón «Open MetaMask to confirm» abre la wallet en otra pestaña: si iOS no lo pasa a la app, la página no se va y no se pierde la operación en curso.
- Sin precio todavía (fin de semana), el valor de la garantía sale «—» en vez de $0.00.


v0.2:
- **WalletConnect** para conectar desde Safari o Chrome del móvil la app de la wallet (MetaMask, Rabby, Trust, OKX…) sin salir de la página. Sin wallet en el navegador, «Connect wallet» va directamente a WalletConnect; con una wallet en el navegador, se elige entre ella y WalletConnect (en el ordenador, con QR). Mientras la wallet tiene que confirmar algo, el aviso lleva un botón «Open MetaMask to confirm» (o la wallet que sea) que abre su app. La sesión se recupera al volver a la página. Sigue el enlace para abrir la página en el navegador de MetaMask, como alternativa.
- El módulo de WalletConnect (`cartera.js`) solo se descarga al elegirlo. Se compila en el VPS, dentro de la caja de `harc` y no como root, con `compilar-cartera.sh`: `npm ci --ignore-scripts` con el `package-lock.json` del paquete (versiones exactas e integridad: @walletconnect/universal-provider 2.23.7 y @walletconnect/modal 2.7.0, las mismas que lleva la web de Hedera) y esbuild.
- **El aviso de cada operación**, fijo abajo de la pantalla: se ve aunque se esté en el grifo o en los mercados (antes salía arriba del panel y desde el grifo no se veía). Los de «hecho» se cierran solos a los 15 s; los de error, con la ×.
- El grifo enseña «En 24 h» en vez de la fecha completa, que no cabía.
- CSP: la de lend.h10xindex.xyz para WalletConnect (relay, API, verificación, iconos y estilos en línea de su ventana).


La web de H10X Lend en Arc testnet: la de Hedera (hlend-web v0.7, lend.h10xindex.xyz) llevada a Arc. Mismo diseño y mismas secciones (panel, mercados al estilo de Aave, oráculos en directo, subastas, pruebas), con los datos de la plataforma desplegada en Arc el 20/12/2026 (h10x-lend-arc).

## Qué cambia respecto a la de Hedera

- **Lectura:** del RPC público de Arc testnet (`https://rpc.testnet.arc.io`), con la misma Lente: una llamada para los 11 mercados con sus oráculos y fuentes, otra para las posiciones de la cuenta y otra para el grifo. Los saldos (USDC, las 11 acciones y la garantía depositada en Morpho) van en un lote JSON-RPC; si el RPC no acepta lotes, la web los pide uno a uno. Los eventos de los oráculos (últimos ~40 min) y de las subastas (último día, más o menos) salen de `eth_getLogs`.
- **Wallet:** la del navegador (EIP-1193), descubierta con EIP-6963: MetaMask, Rabby, OKX, Coinbase Wallet y las demás de extensión. Si hay varias, la web deja elegir. Al conectar pide cambiar a Arc testnet y, si la wallet no la conoce, la añade (cadena 5042002, moneda USDC con 18 decimales, RPC y explorador oficiales). En el móvil sin wallet en el navegador, enseña cómo abrir la página dentro de la app de la wallet (enlace directo para MetaMask). Sin WalletConnect ni librerías de terceros: no hay `cartera.js`.
- **Antes de pedir nada a la wallet**, cada transacción se prueba en seco contra el RPC (`eth_call`). Si la red la rechazaría (mercado cerrado, freno, garantía insuficiente…), la web explica el motivo y no abre la wallet. Si una transacción minada revierte, se repite en seco en el bloque anterior para leer el motivo.
- **USDC de Arc:** es lo que se presta y también el gas. La web enseña el saldo, avisa por debajo de 0,5 USDC y enlaza el grifo oficial de Circle (`faucet.circle.com`). Nuestro grifo da solo las 11 acciones de prueba (una petición al día por token, o «pedir todas»).
- **Sin asociación de tokens:** en Arc los tokens son ERC-20, no hace falta aceptarlos.
- **Enlaces:** al explorador de Arc testnet (`explorer.testnet.arc.io`) y, para cada oráculo y en el pie, al código verificado en Sourcify.
- **Textos:** Arc en vez de Hedera; las pruebas incluyen los 66 contratos desplegados y verificados y las 118 pruebas de contratos; las de oráculo y subastas siguen siendo las de Hedera (mismos contratos) y lo dicen.

## Ficheros

- `sitio/`: lo que se publica. `config.js` no viene en el paquete: lo genera `generar-config.py`.
- `generar-config.py`: escribe `sitio/config.js` a partir de `deployments/arc-testnet.json`. Solo lee ese JSON; comprueba cada campo (red, USDC de Arc, direcciones, ids de mercado, LLTV de cada grupo, grifo) y escribe los valores como datos, así que un JSON manipulado no puede meter código en la web. Si algo no cuadra, para sin tocar nada.
- `lendingarc.caddy`: el sitio de Caddy. La CSP solo deja scripts y estilos propios y conectar con el RPC de Arc testnet y con SODAX (precio orientativo con el mercado cerrado).
- `instalar.sh` y `deshacer.sh`.

## Qué toca en el VPS

Solo `/srv/harc-web` y `/etc/caddy/sites/lendingarc.caddy`. No toca `lend.h10xindex.xyz`, ni el Caddyfile, ni otros sitios. El instalador valida Caddy antes y después; si algo falla, restaura lo anterior y no recarga. Al final comprueba el DNS, el HTTPS, que el RPC de Arc acepte peticiones desde la web (CORS) y lotes, y SODAX.

## Requisitos

- En Reown (cloud.reown.com), en el mismo proyecto que lend.h10xindex.xyz, añadir `lendingarc.h10xindex.xyz` a los dominios permitidos. Sin eso, WalletConnect no conecta.
- En GoDaddy, un registro A `lendingarc` con la misma IP que `lend`. Caddy pide el certificado solo cuando resuelve.
- La wallet, con USDC de Arc testnet del grifo de Circle.

## Probado (v0.1)

Con Chrome y Playwright, la web servida con la CSP real de `lendingarc.caddy`, el RPC de Arc testnet y SODAX simulados y una wallet EIP-6963 simulada que registra lo que se le pide, en escritorio (1280 px) y móvil (390 px):

- sin wallet: 11 tarjetas de mercado, 11 oráculos con su último evento (con la hora de su bloque), una subasta reciente y, al conectar, el aviso de abrir la página en la app de la wallet con el enlace de MetaMask;
- un RPC que no acepta lotes: la web pide uno a uno y funciona igual;
- conectar: con una sola wallet conecta directamente; la wallet está en otra red, no conoce Arc, la añade (USDC de 18 decimales) y cambia;
- grifo: `pedir(tNVDA)` y `pedirVarios` con las otras 10, y los saldos nuevos;
- depositar 2 tNVDA: `approve` exacto a Morpho y `supplyCollateral` con la tupla del mercado, comprobados palabra a palabra;
- pedir 300 USDC avisa en la página (máximo 225); un rechazo de la red («insufficient collateral») se explica sin abrir la wallet; pedir 100 manda `borrow` bien codificado, con el factor de salud después (2,25);
- protección: `setAuthorization(pre-liquidación, true)`; rechazo en la wallet: se explica;
- devolver todo: `approve` del USDC con un 0,5 % de margen y `repay` por participaciones;
- TSLA con el mercado cerrado: no deja pedir y enseña el precio orientativo de SODAX;
- español; al volver a la página, la wallet se recupera sin abrirla (`eth_accounts`); desconectar;
- móvil: sin desbordar; en ningún caso hay errores en la consola ni bloqueos de la CSP.

`generar-config.py` rechaza, sin tocar `config.js`: otra red, una dirección con código, un valor desconocido, un LLTV cambiado, un mercado de menos, un id de mercado mal formado, un grifo absurdo y otro USDC.

v0.2, además: sin wallet en el navegador, «Connect wallet» abre WalletConnect (módulo simulado con la misma interfaz), conecta, el aviso fijo abajo se ve desde el grifo con «Open MetaMask to confirm», la transacción del grifo sale bien codificada, la sesión se recupera al volver y desconectar deja el enlace al navegador de MetaMask; con una wallet en el navegador se elige entre ella y WalletConnect.

No se ha podido probar aquí el WalletConnect real (sin salida a su relay) ni la compilación de `cartera.js` (sin npm): las dos se hacen en el VPS. Tampoco se ha podido probar aquí contra el RPC real de Arc ni con una wallet real: es lo primero que hay que mirar al publicarla (el instalador comprueba el CORS del RPC).

Hecho por H10X team. Prototipo en testnet, revisado por el equipo.

## v0.4.1

- Panel: dirección completa de la cuenta con botón «Copiar dirección» (para el grifo de Circle).
- Iconos de las acciones en `sitio/iconos/` (PNG de 128 px, ajustados dentro del círculo). GLD sigue con su monograma.
  Los logos son marcas de cada empresa: no van al repositorio público.
- `generar-config.py` cuenta por separado los mercados en USDC y en EURC.

## v0.5

- Cuatro vistas con el `#hash` de la dirección: **Inicio** (portada y guía), **Mercados** (mercados, oráculo y
  subastas), **Mi cartera** y **Puente** (CCTP). En el móvil, barra de abajo como en una app; en escritorio, arriba.
  Las anclas de antes (`#app`, `#oraculo`, `#como`…) abren su vista.
- **Guía de inicio en 4 pasos** (USDC → acciones de prueba → depositar → pedir prestado), con su check según el estado
  real de la cuenta y el botón del paso que toca. Sin cuenta, invita a crearla con Face ID.
- **Mi cartera**: tipo de cuenta (passkey de Circle, MetaMask, WalletConnect), dirección completa con copiar, valor
  total y desglose; posiciones por mercado con icono, factor de salud, barra de uso del límite, precio de liquidación y
  auto-devolución; tus tokens con icono, saldo, valor en dólares y grifo; actividad reciente de este navegador.
- Pulido: iconos en posiciones y tokens, estados vacíos con siguiente paso, y en el móvil la portada se acorta al
  conectar la cuenta.

## v0.5.1

- **Prestar USDC (o EURC)**: pestaña «Prestar» en cada mercado y botón «Prestar USDC» en su tarjeta. Prestar es
  `approve` exacto y `supply` de Morpho; retirar es `withdraw` por cantidad o, con «Retirar todo», por participaciones
  (sin restos), con el tope de la liquidez libre. Con USDC deja 0,5 en la wallet para el gas (no con passkey).
- «Mi cartera» enseña lo que prestas en cada mercado, con su APY, y lo suma al valor total.
- Vista previa sin precio (mercado aún sin el primer precio): «—» en salud y LTV, en vez de 0,00.
- La pestaña activa de la ventana se desplaza a la vista en el móvil.

## v0.5.2

- Vista propia **Prestar** (quinta pestaña): resumen para prestamistas (lo que prestas, tu APY medio e interés
  estimado al año; sin cuenta, el total del protocolo), filtro USDC/EURC y una tarjeta por mercado con APY de depósito,
  total prestado, liquidez libre, uso y lo tuyo, con «Prestar» y «Retirar». Primero los mercados donde ya prestas.
- Antes de enviar, la web pregunta a la wallet qué cuenta tiene ahora (`eth_accounts`; si no hay, la pide). Si la
  wallet del móvil perdió el permiso («must provide an Ethereum address»), lo explica y vuelve a pedir el permiso.

## v0.6.1

- Selector de red Hedera / Arc en la cabecera (en el móvil, en la portada): «Hedera» lleva a
  `https://lend.h10xindex.xyz/?red=hedera`, que entra directo en la app de Hedera sin volver a preguntar. Caché `v=11`.
