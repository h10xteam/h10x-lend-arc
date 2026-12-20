# H10X Lend en Arc: qué cambia respecto a Hedera

Datos de la red comprobados en docs.arc.io el 20 de diciembre de 2026. Antes de desplegar en mainnet, volver a mirarlos.

## La red

| | Testnet | Mainnet |
|---|---|---|
| Chain ID | 5042002 | 5042 |
| RPC | https://rpc.testnet.arc.io | https://rpc.mainnet.arc.io |
| Explorador | https://explorer.testnet.arc.io | https://explorer.arc.io |
| USDC de prueba | https://faucet.circle.com | — |

- **EVM:** parte de Osaka, así que tiene el almacenamiento transitorio (EIP-1153) que usa la puerta del oráculo.
- **Gas en USDC.** El USDC tiene dos interfaces con un solo saldo:
  - nativa, de 18 decimales: gas, envíos nativos y `msg.value`;
  - ERC-20, de 6 decimales, en `0x3600000000000000000000000000000000000000`.

  Morpho y nuestros contratos usan solo la ERC-20. Nunca se mezcla `msg.value` con `balanceOf()`.
- **Finalidad** determinista en menos de un segundo: basta una confirmación.
- **Marcas de tiempo:** las pone el reloj del proponente, en segundos y sin retroceder. Varios bloques pueden compartir la misma. Las subastas cuentan segundos, así que no les afecta; para ordenar sucesos se usa el número de bloque.
- **Validadores con permiso** (Circle y 11 instituciones). Según Circle, mempool privada desde el lanzamiento.
- **Lista de bloqueo del USDC:** un envío desde o hacia una cuenta bloqueada revierte y gasta el gas.
- `PREVRANDAO` siempre da 0 (no lo usamos).

## Qué cambia en los contratos

| Pieza | Hedera (v0.7.1) | Arc (v0.1.0) |
|---|---|---|
| Tokens | HTS: asociación, cantidades int64, autorizaciones HTS | ERC-20 normales: sin asociación ni topes int64 |
| `LiquidadorSubasta.prepararToken` | Asociaba el contrato y autorizaba int64 máximo | Solo autoriza `type(uint256).max` y rechaza direcciones sin código |
| `PreLiquidacionSubasta` | `prepareHts()` aparte, `htsReady` | Autoriza a Morpho en el constructor, como la original de Morpho |
| `PreLiquidationHTS` | Variante necesaria | Fuera: la original de Morpho funciona tal cual |
| `Grifo` (plataforma v0.5) | — | Fuera. Queda `GrifoPorToken` para las acciones de prueba; el USDC de testnet es el de Circle |
| H10X Oracle, fuentes, pizarras, Actualizador, Lente | — | Sin cambios de código: misma huella que en Hedera |
| Morpho Blue y AdaptiveCurveIrm | Nuestra copia | Testnet: nuestra copia (Morpho no está en Arc testnet). Mainnet: el oficial |

Morpho oficial en Arc mainnet (docs.morpho.org):

- Morpho: `0x34CD04070dD72b14E241112F6d83812Df5Af7fCD`
- AdaptiveCurveIrm: `0xF02615d094Fc02fC031C35fe705e175aA4653f20`

## La puerta del oráculo y los tokens

En Hedera la puerta era segura porque mover un token HTS no ejecuta código. En Arc todos los tokens son contratos, así que hay que decir con precisión qué se exige.

**Cómo funciona.** Dentro de `Morpho.liquidate`:

1. Morpho lee el precio con la puerta abierta.
2. Envía la garantía al `LiquidadorSubasta`.
3. Llama a `onMorphoLiquidate`, que cierra la puerta.
4. Cobra el USDC.

Mientras la puerta está abierta, `price()` da el precio nuevo a cualquiera dentro de esa transacción.

**El riesgo.** Si la transferencia del token de garantía llamara a código de terceros, ese código podría usar el precio de la exclusiva. Por ejemplo, un gancho tipo ERC-777 o un módulo de cumplimiento que haga llamadas no estáticas a contratos que controla otro. Con eso podría liquidar otras posiciones del mismo mercado directamente en Morpho, con la LIF entera, y saltarse la subasta.

Los prestamistas no pierden: Morpho sigue exigiendo que la posición sea liquidable. Pierde el prestatario, que se queda sin la devolución de la subasta.

**La regla.** Un mercado con subasta solo admite como garantía un token revisado antes de crear su oráculo: un ERC-20 sin ganchos de transferencia. Lista de comprobación para mainnet:

- implementación verificada y sin ganchos;
- quién controla el proxy, si es actualizable;
- las comprobaciones de sanciones o de lista, si las hay, son llamadas estáticas (`view`), que no pueden abrir nada.

Si el emisor actualizara el contrato para meter ganchos, eso sería un supuesto de confianza en el emisor, que ya puede congelar el token.

**Lo que ya protege:**

- El USDC se mueve después de cerrar la puerta (en el callback).
- El `LiquidadorSubasta` solo actúa en mercados con el par que declara el oráculo. Lo comprueba `test_subasta_soloMercadosDelParDelOraculo`.

## La lista de bloqueo del USDC

- **Prestatario bloqueado:** la subasta y la pre-liquidación funcionan igual, porque no mueven USDC suyo. La devolución vuelve como garantía dentro de Morpho. Ver `contracts/test/seguridad/Arc.t.sol`.
- **Liquidador bloqueado:** solo se deja fuera a sí mismo; otro puede entrar en la misma ventana.
- **Prestamista bloqueado:** no puede retirar. Es el riesgo normal del USDC, fuera del protocolo.
- **Buzón del protector (v0.3):** si el buzón o su dueño están bloqueados, devolver falla. Se tiene en cuenta en su diseño.

## Mempool y subasta

| | Hedera | Arc |
|---|---|---|
| Mempool | No hay mempool pública | Mempool privada desde el lanzamiento, según Circle |
| Hora de la transacción | Mediana de las horas de los nodos | La pone el proponente, en segundos |

La subasta holandesa sigue sin necesitar un subastador fuera de la cadena. La bonificación depende de `block.timestamp`, y gana la primera transacción aceptada, con la bonificación de ese segundo.

Un proponente podría mover la hora dentro de su margen. Cada segundo vale un 0,05 % de bonificación en la exclusiva (del 0 % al 15 % en 300 s) y un 0,017 % en la pre-liquidación. Es asumible, pero se documenta.

Si Arc adopta AMP (varios proponentes con orden fijo, por ejemplo por comisión de prioridad), a una misma bonificación ganaría quien pague más prioridad, como en otras redes EVM.

## Morpho oficial y los LLTV

El LLTV de un mercado del Morpho oficial tiene que estar habilitado por la gobernanza de Morpho. En Ethereum la lista habitual es 38,5 %, 62,5 %, 77 %, 86 %, 91,5 %, 94,5 %, 96,5 % y 98 %; hay que comprobar la de Arc con `isLltvEnabled(uint256)` y `isIrmEnabled(address)`.

| Grupo | LLTV | En el Morpho oficial |
|---|---|---|
| A | 62,5 % | Entra |
| Fondos | 77 % | Entra |
| B | 55 % | Probablemente no habilitado |
| C | 50 % | Probablemente no habilitado |

Opciones para B y C:

1. bajarlos a 38,5 %;
2. pedir a la gobernanza de Morpho que habilite el 50 % y el 55 % en Arc;
3. empezar solo con A y fondos.

## Fuentes de precio

En Arc hay más fuentes que en Hedera:

- **Chainlink:**
  - Data Feeds: en mainnet desde el 9 de septiembre de 2026;
  - Data Streams: en testnet desde el 19 de febrero de 2026 y en mainnet desde el 15 de septiembre;
  - CCIP.
- Los documentos de Arc listan también **Pyth, RedStone, Chronicle y Stork**.

Plan:

- `FuenteChainlinkStreams` (diseñada en la v0.7.1) como fuente firmada principal, con los streams de acciones de EE. UU. (formato v11);
- Pyth o RedStone como segunda fuente;
- las pizarras, solo para testnet.

Para los xStocks, Chainlink tiene además streams del propio token (por ejemplo AAPLx/USD). Ese precio es el del token en los exchanges, no el de la acción, así que sirve para contrastar y no como fuente principal.

Pendiente de decidir: Chainlink anunció en octubre de 2026 precios de fin de semana para activos tokenizados. Hoy el oráculo deja el mercado cerrado el fin de semana.

## Lo siguiente

- **v0.2:**
  - scripts de despliegue y de demo con ethers v6 contra Arc testnet, con el USDC de Circle;
  - `FuenteChainlinkStreams` probada con informes reales de Arc testnet.
- **v0.3:**
  - web con wallet EVM y lecturas por RPC (la Lente);
  - buzón y protector con Circle Agent Wallets (sus políticas solo funcionan en mainnet; en testnet, los topes del propio buzón);
  - bot de subasta con Circle Wallets;
  - depósitos desde otras redes con Gateway o CCTP;
  - API de riesgo de pago por consulta (Nanopayments, x402).
