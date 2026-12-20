# Subastas de liquidación

En Morpho, y en los mercados de préstamo de Hedera que funcionan igual, cuando una posición pasa el LLTV la liquida el bot más rápido y se lleva la bonificación fija (LIF): el 15 % en el grupo C y el 12,68 % en el A. Aunque a un liquidador le bastara con un 3 %, cobra la LIF entera, y la diferencia la pierde el prestatario. Gana quien tiene menos latencia, no quien pide menos. Con la subasta, la bonificación la fija el liquidador que se conforma con menos (es una subasta de reloj: entre dos bots con el mismo umbral, sigue ganando el más rápido).

H10X Lend subasta las liquidaciones: **gana el liquidador que acepta la bonificación más baja**, y lo que no cobra vuelve al prestatario. Código en `contracts/src/subasta/`; pruebas en `contracts/test/Subasta.t.sol` y `contracts/test/PreLiquidacionSubasta.t.sol`; prueba de testnet con `npm run testnet:subasta`.

## Cómo funciona

Es una subasta holandesa de reloj, dentro del contrato: la bonificación empieza baja y sube con el tiempo, y el primero que llama se la queda al valor de ese momento. Así gana el liquidador que se conforma con menos, porque entra antes que el resto. En Hedera no hay mempool pública y la hora de cada transacción es la mediana de las horas de los nodos, así que la subasta no necesita un subastador fuera de la cadena (la idea se parece a la de SVR de Chainlink, que subasta fuera de la cadena).

Hay dos piezas, una para cada forma de llegar al riesgo.

### 1. Movimientos graduales: PreLiquidacionSubasta

Variante de la PreLiquidation de Morpho (a través de PreLiquidationHTS) que actúa en la franja entre el preLLTV y el LLTV, antes de que la posición sea liquidable en Morpho.

- Cuando la posición entra en la franja, cualquiera abre su subasta con `abrir(prestatario)`. La bonificación sube en línea recta de `preLIF1` a `preLIF2` en `DURACION` segundos.
- Tope (v0.6): la bonificación nunca pasa de la que daría la PreLiquidation original de Morpho a ese LTV (de `preLIF1` en el preLLTV a `preLIF2` en el LLTV). Cerca del preLLTV el tope es bajo (en el grupo C, a un LTV del 46 %, un 1 %); al fondo de la franja llega al 5 %. Así una subasta que siguió abierta mientras la posición se recuperaba no da de golpe la bonificación máxima (hallazgo H-3).
- `preLiquidate` funciona como en la original: devuelve parte de la deuda y se lleva la garantía con la bonificación del momento. El límite de cierre (qué parte de la deuda se puede devolver de una vez) sigue subiendo con el LTV, del 10 % al 50 %.
- Si tras la pre-liquidación la posición queda por debajo del preLLTV, la subasta se cierra sola. Una subasta caduca a los `CADUCIDAD` segundos, y cualquiera puede cerrar la de una posición que vuelve a estar sana con `cerrar(prestatario)`.
- El prestatario la activa una vez con `Morpho.setAuthorization(PreLiquidacionSubasta, true)`. La app lo propondrá al abrir la posición.

En esta franja la subasta es la única vía: Morpho no deja liquidar por debajo del LLTV.

### 2. Caídas bruscas: LiquidadorSubasta y la ventana exclusiva de H10X Oracle

Una caída al abrir la bolsa puede pasar la franja de golpe. Ahí el H10X Oracle ya pone el freno (`VENTANA`). En la v0.4, al acabar el freno abre una **ventana exclusiva** (`EXCLUSIVA` segundos) en la que solo el contrato `LiquidadorSubasta` puede usar el precio nuevo:

| Tiempo desde la caída | Quién puede usar el precio |
|---|---|
| 0 → `VENTANA` | Nadie (freno) |
| `VENTANA` → `VENTANA + EXCLUSIVA` | Solo el LiquidadorSubasta |
| Después | Todos, como siempre |

Durante la exclusiva:

- la bonificación del liquidador empieza en `BONUS_INICIAL` y sube en línea recta hasta la LIF de Morpho al final de la ventana;
- el LiquidadorSubasta liquida en Morpho, que le entrega la garantía con la LIF completa;
- el liquidador recibe `incautado × (1 + bonificación) / LIF` y paga lo que Morpho cobra;
- el resto vuelve al prestatario como garantía en el mismo mercado, a su nombre.

Ejemplo de testnet (grupo C, LIF del 15 %): si un bot liquida 1 tMSTR a 135 $ con una bonificación del 5 %, paga 117,4 tUSDC y recibe 0,913 tMSTR. Los 0,087 tMSTR restantes, unos 11,7 $, vuelven al prestatario. Con Morpho directamente, el bot se habría quedado el tMSTR entero.

Si la liquidación se lleva toda la garantía (deuda incobrable), no hay devolución: el liquidador recibe lo mismo que con Morpho, porque el prestatario ya no tiene deuda que proteger y lo que falte lo absorben los prestamistas, como en Morpho.

Desde la v0.6, eso solo se permite cuando la deuda incobrable es inevitable: cuando la garantía, valorada con la bonificación de la subasta en ese momento, no alcanza para la deuda (LTV ≥ 1 / (1 + bonificación)). Si alcanza, `liquidar` revierte con `DeudaIncobrableEvitable` y el liquidador tiene que pedir menos garantía; con cada liquidación parcial el LTV baja. Hasta la v0.5, el liquidador podía pedirlo todo para saltarse el reparto y cobrar la LIF entera (hallazgo H-1). En el grupo C, la deuda incobrable solo es posible al final de la exclusiva y tras una caída de más del 42 % desde el LLTV.

## Cómo puja un bot

1. Autoriza al contrato a cobrarle el préstamo. En Hedera es una autorización HTS de USDC: para el LiquidadorSubasta, y para la PreLiquidacionSubasta si va a pre-liquidar.
2. Vigila:
   - en la pre-liquidación, `bonusActual(prestatario)`;
   - tras una caída, `ventanaExclusiva()` del oráculo y `bonusActual(mercado)` del LiquidadorSubasta.
3. Cuando la bonificación llega a lo que acepta, ejecuta una de estas dos llamadas:
   - `preLiquidate(prestatario, 0, participaciones, "")`;
   - `liquidar(mercado, prestatario, garantía, 0, receptor)`.

Si el bot no tiene capital, puede envolver la llamada en un préstamo flash de Morpho, que es gratuito, y vender la garantía dentro de la misma transacción.

## Lo que no cubre

- **Una posición que pasa el LLTV poco a poco** y fuera de un frenazo se liquida en Morpho como siempre: el más rápido se lleva la LIF entera. El oráculo no puede saber si `price()` se llama para liquidar o para pedir prestado. Por eso existe la pieza 1: un movimiento gradual pasa antes por la franja de pre-liquidación. Si el prestatario no la activó, su posición se liquida como en Morpho.
- **Subastas viejas.** Si se abre la subasta de una posición que luego vuelve a estar sana y nadie llama a `cerrar()`, en una nueva caída antes de la caducidad la bonificación sigue donde iba. Desde la v0.6 lo limitan el tope de la curva original (nunca más que la PreLiquidation de Morpho a ese LTV) y la caducidad de 10 minutos. Un keeper que cierre las subastas de posiciones sanas lo dejaría en nada (cerrar solo cuesta el gas).
- **Durante la exclusiva** tampoco se puede pedir prestado ni retirar garantía, igual que con el freno: son unos minutos más. Devolver y añadir garantía sí se puede, así que el prestatario tiene tiempo de salvar su posición. La pre-liquidación por subasta espera a que acabe la exclusiva.

## Seguridad

- Sin dueño y sin parámetros que cambiar: el oráculo guarda la dirección del LiquidadorSubasta al crearse y nadie puede cambiarla.
- La «puerta» del oráculo vive en el almacenamiento transitorio (EIP-1153, HIP-865 en Hedera) y se borra al acabar la transacción. Solo el LiquidadorSubasta la abre, y se cierra en el callback de liquidación de Morpho, así que el bot nunca recupera el control con la puerta abierta. Para entonces Morpho ya ha enviado la garantía al contrato de subasta: es seguro porque un token HTS no ejecuta código al moverse, y por eso solo se admiten como garantía tokens HTS (el oráculo fija el par de tokens del mercado), nunca un contrato ERC-20 con código. Una prueba comprueba que un bot que liquida por la subasta y luego intenta liquidar directamente en la misma transacción no puede.
- El LiquidadorSubasta solo actúa en mercados con el par de tokens que declara el oráculo. Así ningún token con código propio puede ejecutarse mientras la puerta está abierta.
- Los dos contratos se preparan para HTS sin autorizaciones infinitas: se asocian a sus tokens y autorizan a Morpho por `type(int64).max`, como PreLiquidationHTS.

## Parámetros

| Parámetro | Plataforma de testnet (v0.6) | Mainnet (propuesta) |
|---|---|---|
| Freno del oráculo (`VENTANA`) | 15 min | 15 min |
| Exclusiva de la subasta (`EXCLUSIVA`) | 5 min | 5 min |
| Gracia de un freno acabado (`GRACIA`) | 15 min | 15 min |
| Bonificación del LiquidadorSubasta | 0 % → LIF − 1 | 0 % → LIF − 1 |
| Pre-liquidación: bonificación | 0 % → 5 % en 5 min, con el tope de la curva según el LTV | igual |
| Pre-liquidación: caducidad | 10 min | 10 min |
| Pre-liquidación: límite de cierre | 10 % → 50 % | 10 % → 50 % |

La prueba `npm run testnet:subasta` de la v0.4 usó ventanas cortas (2 minutos de freno, 2 de exclusiva y 2 hasta el 5 %) para no tardar.

## Pruebas

- `forge test`: 23 pruebas nuevas. Entre ellas:
  - la exclusiva solo deja usar el precio a la subasta y `actualizar()` espera a que acabe;
  - la bonificación sube en línea recta y gana quien acepta menos;
  - el reparto, también con valores al azar;
  - sin devolución cuando hay deuda incobrable;
  - un split no se subasta;
  - solo se actúa en mercados del par y solo dentro de la ventana;
  - la puerta se cierra antes de volver al bot;
  - preparación de HTS;
  - la pre-liquidación por tiempo: abrir, cerrar, caducar, cierre automático y límite de cierre.
- `npm run testnet:subasta`: el mismo escenario con tokens HTS reales.
