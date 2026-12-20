# H10X Lend en Arc · v0.4

Integraciones para el grant de Circle, sobre la plataforma ya desplegada (no se toca nada de lo que hay).

## Contratos nuevos

- **`EscudoH10X`** (`contracts/src/proteccion/`): protección automática de préstamos. El prestatario deja por mercado un
  presupuesto en el token del préstamo (USDC o EURC), un umbral (≥ 1,02) y un objetivo de factor de salud. Si baja del
  umbral, cualquiera puede llamar a `proteger(usuario, mercado)`: devuelve deuda en Morpho en su nombre hasta el
  objetivo (o hasta donde llegue el presupuesto) y paga a quien llama el 0,2 % de lo devuelto. Solo el prestatario puede
  retirar su presupuesto, en cualquier momento. Sin dueño ni nada cambiable; no necesita autorizaciones en Morpho.
- **`FuenteCruzada`**: fuente de H10X Oracle para préstamos en otra moneda: precio de la acción en USD ÷ precio del euro
  en USD, con la fecha de la acción. El euro cuenta si está entre 0,5 y 2 $ y tiene menos de 25 h.
- **`FuenteChainlink`**: fuente que lee un feed de Chainlink desplegado en Arc (Data Feeds está en Arc). Sirve para el
  euro ahora (si hay feed EURC/USD o EUR/USD en Arc testnet) y para las acciones cuando Chainlink publique en Arc sus
  feeds de acciones tokenizadas.

Pruebas: `contracts/test/V04.t.sol` (fuente cruzada sola y dentro de un H10X Oracle de EURC, Chainlink con todos los
casos de error, escudo: sano, hasta el objetivo con comisión, presupuesto corto, deuda entera sin restos, mercado
cerrado, solo el dueño retira, parámetros, y un fuzz de que nunca gasta más del presupuesto).

## Despliegue (`scripts/desplegar-v04.sh`, `V04Arc.s.sol`)

EscudoH10X, la fuente del euro y 4 mercados de préstamo en **EURC** (NVDA, AAPL, MSFT, SPY) con los mismos
parámetros que los de USDC: oráculo con las dos fuentes de la acción divididas por el euro, mismos LLTV por grupo,
pre-liquidación con subasta y el mismo liquidador. Liquidez: el 90 % del EURC de la cuenta de despliegue, repartido.
Escribe `deployments/arc-testnet-v04.json`.

El euro: si `.env` tiene `ARC_CHAINLINK_EURUSD` (compruébalo con `node scripts/chainlink-arc.mjs 0x…`), lo da Chainlink
en Arc; si no, el alimentador lo publica en el índice 1000 de la pizarra Chainlink (EUR/USD de Chainlink en Arbitrum).

## Alimentador

- `alimentador-fuentes.mjs` busca también el feed EUR/USD de Chainlink en Arbitrum (`fx` en el fichero).
- El alimentador publica EUR/USD (si la v0.4 lo lee de la pizarra y el feed tiene menos de 24 h) y llama a
  `actualizar()` también para los oráculos de EURC (cuando se publica su acción o el euro).

## Agente protector (`scripts/agente-protector.mjs`, `harc-agente.service`)

Encuentra las posiciones protegidas (registros `Depositado` del escudo), lee `estado()` cada 15 s y, si una es
activable, prueba `proteger()` en seco y la envía. Firma con una **wallet de Circle** controlada por el desarrollador
(API W3S, `scripts/lib/circle.mjs`, sin dependencias: el entity secret se cifra con RSA-OAEP SHA-256 en cada petición)
o, si no está configurada, con una clave local. `node scripts/agente-circle.mjs secreto | wallet | ver` la prepara.
Pruebas sin red: `node scripts/pruebas-agente.mjs`.

## v0.4.1

- `contracts/test/V04.t.sol` desplegaba Morpho y el IRM (0.8.19) importándolos en un fichero 0.8.27, y forge no puede
  compilar eso («Found incompatible versions»). Ahora los despliega por artefacto (`deployCode`), como el resto de
  pruebas en 0.8.27. Los contratos y el script no cambian.

## v0.4.2

- `verificar-contratos.mjs` lee también el envío de la v0.4 (`broadcast/V04Arc.s.sol`), así que verifica en Sourcify
  EscudoH10X, las fuentes nuevas, los oráculos y las pre-liquidaciones de los mercados en EURC. Los que ya estaban
  verificados se saltan.
- `desplegar-v04.sh` enseña bien el número de pruebas que pasan.
