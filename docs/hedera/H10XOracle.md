# H10X Oracle

Oráculo para los mercados de Morpho Blue de H10X Lend: una acción tokenizada como garantía y un dólar estable como préstamo. **No pone precios**: los lee de 1 a 3 fuentes independientes y decide si se pueden usar. Código en `contracts/src/oraculo/`; pruebas en `contracts/test/H10XOracle.t.sol`.

## Por qué

- Desde el 6 de diciembre de 2026 las bolsas de EE. UU. negocian 23 horas al día, 5 días a la semana (pausa diaria de 20:00 a 21:00 de Nueva York). Pyth Core gratuito solo da el horario normal; Pyth Pro y Chainlink, 24/5, de pago. Los fines de semana sigue sin haber mercado.
- En los datos de 10 años (`npm run datos:huecos`), el 63 % de las caídas grandes al abrir pasaron de noche entre semana: con precio 23/5 dejan de ser saltos.
- Poner nosotros los precios sería un riesgo (quien pone el precio decide las liquidaciones) y un problema de licencia de datos. H10X Oracle combina proveedores y aplica reglas; no inventa nada.

## Reglas

| Regla | Qué hace | Testnet | Mainnet (propuesta) |
|---|---|---|---|
| Frescura | Solo cuentan las fuentes con precio de menos de `MAX_EDAD` y con una fecha que no vaya más de `MAX_ADELANTO` (60 s, desde la v0.7.1) por delante del bloque. Con menos de `MIN_FUENTES`, mercado cerrado: fines de semana, festivos, la pausa diaria o un proveedor caído, sin calendario en el contrato. | 300 s, 2 de 2 | 60–120 s, 2 de 3 |
| Acuerdo | Dos fuentes: tienen que coincidir dentro de `MAX_DESACUERDO` (se usa la media). Tres: la mediana, con al menos otra que coincida con ella. | 1,5 % | 1,5 % |
| Freno | Si el precio se separa de la media móvil (EMA) más que `UMBRAL_FRENO`, no se acepta hasta que pasen `VENTANA` segundos desde que alguien llama a `actualizar()`. Pasada la ventana se acepta tal cual: un error de un momento se filtra, y una caída real se aplica con retraso sin dejar el mercado parado. | 5 %, 2 min | 5 %, 15 min |
| Media móvil | `actualizar()` la acerca al precio según el tiempo pasado (`VIDA_EMA`). Una subida o bajada fuerte y continua (más del 5 % por encima de la media de la última hora) también pasa por la ventana. | 1 hora | 1 hora |
| Evento corporativo | Un salto mayor que `MAX_CONFIRMABLE` (un split, por ejemplo) nunca se acepta solo. | 45 % | 45 % |
| Exclusiva (v0.4, opcional) | Acabado el freno, durante `EXCLUSIVA` segundos solo el contrato `SUBASTA` (LiquidadorSubasta) puede usar el precio nuevo; `actualizar()` no lo acepta hasta el final. Así las posiciones que deja liquidables la caída se subastan. Ver `docs/Subastas.md`. | 2 min | 5 min |
| Freno vigente (v0.6) | Un freno solo vale para el movimiento que vio. `actualizar()` apunta en `precioFreno` el último precio que ve durante el freno. Si el precio se mueve más que `UMBRAL_FRENO` desde ahí, o si el freno lleva más de `GRACIA` segundos acabado sin que nadie acepte el precio, `price()` revierte (`Frenado(0)`) y el siguiente `actualizar()` pone un freno nuevo. Un evento corporativo no caduca: espera al guardián. | gracia de 15 min | gracia de 15 min |

Mientras `price()` revierte, Morpho no deja pedir prestado, retirar garantía con deuda ni liquidar, y sí deja devolver y añadir garantía.

## El guardián

Una cuenta (en mainnet, un multisig) con tres poderes, ninguno para poner un precio:

- `cerrarPorEmergencia(true/false)`: para el mercado si una fuente está comprometida.
- `ajustarMultiplicador(nuevo)`: solo con un evento corporativo en curso y solo si, con el multiplicador nuevo, el precio de las fuentes queda a menos del 5 % de la media móvil anterior. Con un split 10:1 el precio vuelve a donde estaba y nadie es liquidado; el guardián no puede elegir un multiplicador que baje el precio para forzar liquidaciones.
- `aceptarMovimiento()`: solo con un evento corporativo en curso, para un movimiento real de más del 45 %. El precio sigue siendo el de las fuentes.

Sin guardián (dirección 0), `MAX_CONFIRMABLE` tiene que ser infinito: todo se acepta pasada la ventana.

## Quién llama a actualizar()

Cualquiera: un keeper cada pocos minutos en horario de bolsa (unos 50.000 de gas por llamada), un liquidador o un usuario antes de operar. `price()` es una vista y no cambia nada. Si nadie llama durante horas y el precio se separa más del 5 %, `price()` revierte hasta que alguien llame y pase la ventana.

Hasta la v0.5, un freno que nadie quitaba (el precio volvía y nadie llamaba a `actualizar()`, o la bolsa cerraba con el freno puesto) dejaba pasar sin freno ni subasta una caída posterior, incluido el hueco de la apertura siguiente (hallazgo H-2 de `docs/SEGURIDAD.md`). Desde la v0.6, ese freno ya no vale: la caída nueva tiene su propio freno y su exclusiva. El alimentador sigue llamando a `actualizar()` tras cada publicación, así que una caída que sigue en pasos pequeños no vuelve a empezar la ventana.

## Fuentes

- `FuentePyth`: lee `getPriceUnsafe` de Pyth (Core o Pro, el mismo formato), descarta precios no positivos y los de un intervalo de confianza más ancho que `MAX_CONF_BPS`, y pasa el precio a 18 decimales. El precio de Pyth lo publica quien quiera con `updatePriceFeeds` (modelo pull).
- `FuenteManual`: solo para testnet y pruebas. Simula proveedores que coinciden, discrepan o dejan de publicar (precio 0).
- `FuentePizarra` (v0.7): lee un índice de una `PizarraPrecios`, donde el alimentador publica muchos precios por lotes. En testnet, cada oráculo tiene dos: la pizarra de Chainlink y la de SODAX. La hora de cada precio la pone el bloque. Solo para testnet, como `FuenteManual` (la misma clave publica en las dos; ver H-4 en `SEGURIDAD.md`).
- Chainlink: pendiente, cuando confirmemos que sus precios 24/5 de acciones están en Hedera.

## Escala

`price()` = precio en USD por token (18 decimales) × 10^(18 + decimales del préstamo − decimales de la garantía). Con tUSDC (6) y una acción de 8 decimales, 180 $ → 180e34, el mismo valor que usaban el ManualOracle y las pruebas de la v0.2. Supone que el token del préstamo vale 1 USD.

## Pruebas

`forge test` (25 pruebas en `H10XOracle.t.sol`, más las de la exclusiva en `Subasta.t.sol`): escala con cualquier combinación de decimales, media de dos fuentes y desacuerdo, mediana de tres con una fuente loca, frescura y mercado cerrado, una fecha en el futuro que no cuenta (v0.7.1), freno que retrasa la caída, error de un momento que se filtra, caída que sigue durante la ventana, media móvil con pasos pequeños y con una tendencia fuerte, fin de semana sin hueco, split que el guardián resuelve sin poder mover el precio, movimiento real aceptado por el guardián, sin guardián, cierre de emergencia, configuración inválida, `FuentePyth` (exponentes, confianza, precio negativo, feed inexistente) y, dentro de Morpho, un freno que retrasa la liquidación y un split que no liquida a nadie.

## Pendiente

- Fuente de Pyth real en testnet (precio de NVDA vía Hermes) y de Chainlink.
- Hecho en la v0.4: la ventana exclusiva para el contrato de subastas de liquidación (`docs/Subastas.md`).
