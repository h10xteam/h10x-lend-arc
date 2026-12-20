# H10X Lend · revisión de seguridad (13 de diciembre de 2026; v0.7.1)

Revisión hecha por el equipo, no una auditoría externa. Cubre los contratos propios, su integración con Morpho Blue (sin modificar), la plataforma desplegada en testnet, el alimentador de precios y la web.

**v0.7.1 (13 de diciembre):** una revisión externa de un día sobre la v0.7.0 (no es una auditoría) añade R-1 a R-4, P-1 y A-1 (sección «Revisión del 13 de diciembre»). R-4 queda arreglado y los oráculos de testnet se renuevan con él; P-1 y A-1, también. R-1 va al periodo del concurso, y R-2 y R-3, a antes de mainnet.

**v0.6 (12 de diciembre, tarde):** arreglados H-1, H-2 y H-3 en los contratos, con pruebas que exigen el comportamiento seguro, fuzzing dirigido y tres invariantes nuevas. La plataforma de testnet se vuelve a desplegar con ellos y la de la v0.5 queda retirada (oráculos cerrados por el guardián). Siguen abiertos, por ser de mainnet, H-4, H-5 y H-6.

## Qué protegemos y de quién

**Lo que hay que proteger:**
- la garantía de los prestatarios;
- el USDC de los prestamistas;
- el precio que usa cada mercado;
- las claves: la de despliegue (owner de Morpho y guardián en testnet) y la del alimentador.

**Quién puede atacar:**
- cualquiera: bots, prestatarios y liquidadores que buscan más de lo que les toca;
- un proveedor de precios que falla o miente;
- quien robe una clave del servidor;
- el guardián o el owner, si actuaran mal;
- el emisor del token (SODAX y Robinhood), que tiene claves de administración y emisión.

## Ataques probados (contracts/test/seguridad)

Todos estos ataques fallan, como deben:

| Ataque | Defensa | Prueba |
|---|---|---|
| Abrir o cerrar la puerta de la exclusiva sin ser la subasta | `SoloSubastador` | `test_ataque_nadieAjenoTocaLaPuerta` |
| Publicar un precio en una fuente ajena | `SoloOwner` | `test_ataque_nadieAjenoPublicaPrecios` |
| Actuar como guardián, o como guardián sin evento corporativo | `SoloGuardian`, `SinEventoCorporativo` | `test_ataque_soloElGuardianYNuncaUnPrecio` |
| Elegir un multiplicador que mueva el precio (fuzzing de 1 a 1e24) | Solo se acepta si el precio queda a menos del 5 % de la media | `testFuzz_ataque_guardianNoEligeElPrecio` |
| Llamar al callback de la subasta para cobrar a otro | `SoloMorpho` y `SinLiquidacionEnCurso` | `test_ataque_callbackDeLaSubastaDirecto` |
| Llamar al callback de la pre-liquidación con datos falsos | `NotMorpho` | `test_ataque_callbackDeLaPreLiquidacionDirecto` |
| Dejar la puerta abierta con una liquidación que revierte | La puerta es almacenamiento transitorio y revierte con la llamada | `test_ataque_laPuertaNoQuedaAbiertaSiLaLiquidacionRevierte` |
| Usar el precio de la exclusiva después de la subasta, en la misma transacción | La puerta se cierra antes de devolver el control | `test_ataque_trasLaSubastaNoSeUsaElPrecio` |
| Pre-liquidar durante el freno o la exclusiva | El oráculo no da precio | `test_ataque_preLiquidarDuranteElFrenoYLaExclusiva` |
| Volver a entrar en la pre-liquidación desde el callback | No da más bonificación que dos llamadas seguidas | `test_ataque_reentradaEnLaPreLiquidacion` |
| Cerrar la subasta de otro para reiniciar su bonificación | `PosicionEnRiesgo` | `test_ataque_nadieCierraUnaSubastaEnCurso` |
| Subastar un mercado que no es del par del oráculo | `MercadoNoValido` | `test_ataque_subastaSoloConMercadosDelOraculo` |
| Liquidar sin precio (fuentes viejas) | Ni Morpho, ni la subasta, ni la pre-liquidación | `test_ataque_sinPrecioNadieLiquida` |
| Dejar al prestatario sin salida | Con el mercado cerrado se devuelve y se añade garantía | `test_ataque_conElMercadoCerradoSeDevuelveYSeAnadeGarantia` |
| Precios extremos (de 1e-6 $ a 1e9 $) | Sin desbordes y con la escala exacta | `testFuzz_ataque_preciosExtremos` |
| Pedir toda la garantía en la subasta para cobrar la LIF entera (H-1) | `DeudaIncobrableEvitable`, salvo deuda incobrable inevitable | `test_H1_*`, `testFuzz_H1_nuncaDeudaIncobrableEvitable` |
| Aprovechar un freno viejo para pasar una caída nueva sin freno ni subasta (H-2) | `Frenado(0)` y freno nuevo en `actualizar()` | `test_H2_*`, `test_freno_saltoQueElFrenoNoVio_frenoNuevo`, `test_freno_caducaSinActualizar`, `test_freno_huecoDelLunesConElFrenoDelViernes` |
| Cobrar la bonificación máxima de una subasta de pre-liquidación vieja (H-3) | Tope de la curva original según el LTV y caducidad de 10 minutos | `test_H3_*`, `testFuzz_H3_bonusNuncaPasaDeLaCurva` |

## Invariantes con estado

Secuencias al azar de:
- movimientos de precio de hasta un 45 % de golpe, paso del tiempo y fuentes que envejecen;
- préstamos (también al máximo del LLTV), devoluciones y depósitos;
- subastas (también pidiendo toda la garantía, en cualquier momento de la exclusiva), pre-liquidaciones y liquidaciones directas en Morpho.

Lo que se comprueba tras cada llamada:
1. Los contratos de subasta nunca se quedan tokens.
2. Morpho tiene siempre los tokens que dice tener.
3. El reparto de la subasta suma lo incautado, el liquidador recibe y paga lo que dice, y la pre-liquidación nunca da más del 5 % ni más que la curva original a ese LTV (v0.6).
4. La subasta nunca deja una deuda incobrable que la garantía cubría con su bonificación (v0.6).
5. Un precio a más del 5 % de la media solo sale después del freno y de la exclusiva, con un freno vigente (no caducado) que vio ese precio a menos de un 5 % (v0.6).

Resultado: **1.000 secuencias de 200 llamadas por invariante y 20.000 casos de cada fuzzing, sin un solo fallo** (`npm run seguridad`; 109 pruebas).

**Hasta dónde llegaba (P-1, v0.7.1):** al azar, casi todas las secuencias acaban con el mercado cerrado o la posición sana. En 1.000 secuencias de 200 llamadas solo hubo 12 subastas y ninguna con deuda incobrable: la invariante 4 se cumplía porque nunca se ponía a prueba (la cubrían las pruebas unitarias y el fuzzing de H-1). Desde la v0.7.1, el Manejador tiene dos acciones guiadas que recorren de una vez una caída real (posición cerca del LLTV, caída del 10 al 45 %, freno, un momento al azar de la exclusiva y subasta) y la franja de pre-liquidación. `contracts/test/seguridad/Cobertura.t.sol` mide las dos campañas con secuencias fijas, comprueba las invariantes al final de cada una y falla si la guiada no llega a un mínimo:

| 1.000 secuencias de 200 llamadas | Al azar | Guiada |
|---|---|---|
| Subastas | 12 | 5.909 |
| Subastas con deuda incobrable inevitable | 0 | 391 |
| Subastas de toda la garantía rechazadas por deuda evitable (H-1) | — | 2.956 |
| Pre-liquidaciones | 336 | 3.471 |
| Secuencias sin ninguna subasta | 989 | 6 |

Pendiente: varios prestatarios y un IRM de verdad (hoy, un prestatario e interés cero), y la verificación formal de `PreLiquidacionSubasta` con las especificaciones de Certora que trae Morpho.

**Mutaciones (v0.6):** para comprobar que las pruebas detectan de verdad cada fallo, se quitó cada arreglo por separado y se volvió a pasar la campaña:

| Arreglo quitado | Lo detectan |
|---|---|
| H-1: la comprobación de la deuda incobrable evitable | 2 pruebas unitarias y el fuzzing (en 15 casos) |
| H-2: el salto que el freno no vio | 2 pruebas unitarias y la invariante 5 |
| H-2: la caducidad del freno | 1 prueba unitaria y la invariante 5 |
| H-3: el tope de la curva | 3 pruebas unitarias y el fuzzing (en 7 casos) |

La campaña encontró dos fallos en las propias pruebas, no en los contratos:
- un redondeo en el límite del 5 % (el contrato usa «más del 5 %», y la prueba ya calcula igual);
- un saldo leído antes de tiempo.

## Revisión en vivo de testnet (`npm run seguridad:testnet`)

Sin gastar nada: solo lecturas y simulaciones en el mirror node.

- **Configuración real de cada contrato desplegado:**
  - el owner de Morpho y las comisiones;
  - cada mercado, con sus tokens, oráculo y LLTV;
  - los parámetros de cada oráculo, su guardián, su subasta y su par;
  - el dueño de cada fuente;
  - la pre-liquidación y su oráculo;
  - la preparación de la subasta y del grifo.
- **Ataques simulados desde una cuenta sin permisos** (la del alimentador): abrir la puerta, actuar de guardián, cobrar callbacks, cambiar el owner de Morpho y subastar sin ventana. Que otra cuenta publique precios se prueba con la de despliegue. Cada ataque tiene que revertir con su error.
- **Primera pasada en el VPS (12 de diciembre):** 81 comprobaciones bien y ninguna mal. Las simulaciones desde una dirección inventada no llegaban al contrato (el mirror node no simula desde cuentas que no existen), así que la v0.5.3 usa una cuenta real.
- **Segunda pasada (v0.5.3):** 103 bien, 0 mal y 1 aviso, el de MSTR con una sola fuente real (H-5). Todos los ataques simulados revierten con su error.
- **v0.6, además:**
  - el código de cada contrato desplegado (Morpho, subasta, oráculos, fuentes, pre-liquidaciones y grifo) se compara con el compilado en el paquete, sin los huecos de los inmutables, que dependen de cada despliegue;
  - los parámetros nuevos: `GRACIA` del oráculo y `DURACION` y `CADUCIDAD` de la pre-liquidación;
  - los mercados retirados de la v0.5: oráculo cerrado por el guardián, sin la liquidez de la cuenta de despliegue, y pedir prestado en ellos revierte con `CerradoPorGuardian`.
- **v0.7, además** (11 mercados; salida compacta, una línea por sección si todo está bien):
  - las dos pizarras de precios son del alimentador, y otra cuenta (la de despliegue) no puede publicar en ellas;
  - cada fuente de pizarra lee su pizarra y el índice de su valor, y cada oráculo tiene exactamente esas dos fuentes;
  - el código de los seis contratos nuevos es el del paquete;
  - la Lente lee los 11 mercados y sus oráculos en una llamada;
  - el grifo por token reparte tUSDC y los 11 tokens en las cantidades del catálogo, una vez al día por token, y no da un token que no reparte;
  - los mercados retirados de la v0.6, igual que los de la v0.5.

## v0.7: contratos nuevos

Seis contratos pequeños, sin dueño salvo la pizarra, para que 11 mercados (y más adelante, 40) no multipliquen el coste ni las lecturas. Detalle en `docs/CAMBIOS-v0.7.0.md`.

- **PizarraPrecios:**
  - solo publica su dueño, que es inmutable;
  - la hora de cada precio la pone el bloque, así que el alimentador no puede publicar un precio con hora vieja ni futura;
  - el precio ocupa 192 bits, y el resto de la entrada no puede pisar otro índice;
  - un precio 0 se guarda como «sin precio», y el oráculo cierra el mercado.

  Riesgo: el mismo que con las fuentes manuales (H-4). Una sola clave publica en las dos pizarras.
- **FuentePizarra:** sin estado y sin permisos. Si la pizarra no tiene precio, el oráculo lo trata como una fuente sin precio fresco.
- **FabricaPizarra:** cualquiera puede crear pizarras y fuentes. Solo valen las del despliegue propio: la revisión en vivo comprueba que cada oráculo apunta a las suyas.
- **Actualizador:** sin estado ni permisos.
  - Llama a `actualizar()`, que ya podía llamar cualquiera.
  - Una dirección sin código se salta antes de llamarla (si no, revertiría fuera del try/catch), y un oráculo que revierte no para a los demás.
  - Solo lo usa el alimentador, con sus oráculos.
- **GrifoPorToken:**
  - apunta la petición antes de transferir (comprobaciones, efectos y después la llamada);
  - pedir el mismo token dos veces en `pedirVarios` revierte entero;
  - solo reparte los tokens fijados al desplegarlo.

  Riesgo: el del grifo anterior (H-7).
- **Lente:** solo lectura, sin estado.
  - Cada lectura de un oráculo o de un token va en try/catch: uno que falla deja sus campos a 0 y no tumba la llamada.
  - La web trata un oráculo que no responde como mercado cerrado.

Pruebas: 14 de la plataforma v0.7 (`contracts/test/PlataformaV07.t.sol`), con fuzzing del empaquetado de la pizarra. En total, 123 pruebas en local.

## Herramientas

- **Slither (v0.7):** ningún aviso medio o alto en los contratos nuevos. Los bajos son los esperables:
  - llamadas dentro de un bucle (la Lente y el Actualizador existen para eso);
  - el evento del grifo después de la transferencia;
  - una comparación de tiempo en el grifo.

  El resto de avisos son los de la v0.6, en el mismo código.
- **Slither 0.11.6 (v0.6):** 52 avisos sin contar los de estilo (50 en la v0.5) y ninguno real.
  - Los tres «altos» son los callbacks de Morpho, que solo puede disparar el propio contrato (el mismo patrón que la PreLiquidation de Morpho).
  - El resto: comparaciones de tiempo de las subastas, llamadas al precompilado de HTS y variables que empiezan en cero a propósito. Los dos nuevos son de la comprobación del freno vigente: una comparación de tiempo y otra con cero.
- **Huellas:** el bytecode de Morpho sigue idéntico al revisado.
- **Web:** sin `innerHTML`, `eval` ni scripts de terceros. La CSP es estricta y las aprobaciones son por la cantidad exacta (más un 0,5 % al devolverlo todo).

## Hallazgos

Hasta la v0.5.3, las pruebas `contracts/test/seguridad/Hallazgos.t.sol` **demostraban** H-1, H-2 y H-3. En la v0.6 están arreglados y esas pruebas exigen el comportamiento seguro con los mismos escenarios.

### H-1 (medio, arreglado en la v0.6). En una caída muy fuerte, el liquidador podía saltarse la subasta

**Qué pasa:**
- Si la liquidación deja la posición sin garantía, `LiquidadorSubasta` da al liquidador todo lo incautado, como Morpho, porque hay deuda incobrable.
- Pero quedarse sin garantía lo decide el liquidador: si pide el 100 % en vez del 99,9 %, se lleva la bonificación completa de Morpho, el prestatario no recupera nada y los prestamistas pagan la deuda incobrable.
- En la prueba (LTV del 89,8 % tras una caída del 44 %), pedirlo todo le da al liquidador casi el doble, y los prestamistas pierden 28 tUSDC. Pidiendo el 99,9 %, la posición queda sana y no hay deuda incobrable.

**Cuándo puede ocurrir:** con un LTV por encima de 1/LIF. Desde el LLTV de cada grupo, eso exige una caída de más del 29,6 % (A), el 36,8 % (B), el 42,5 % (C) o el 17,3 % (fondos), mayor que cualquiera de las 37.269 aperturas medidas. Es raro, pero es justo la caída para la que existe la subasta.

**Arreglo (v0.6):** `LiquidadorSubasta` lee la posición (con el interés al día) y el precio antes de liquidar. Si la liquidación deja la posición sin garantía, solo la acepta cuando la deuda incobrable es inevitable: cuando la garantía, valorada con la bonificación de la subasta en ese momento, no alcanza para la deuda (LTV ≥ 1 / (1 + bonificación)). Si alcanza, revierte con `DeudaIncobrableEvitable` y el liquidador tiene que pedir menos. Cada liquidación parcial baja el LTV, así que pidiendo poco a poco no se llega a la deuda incobrable. Al final de la exclusiva la bonificación es la de Morpho y la regla coincide con la suya.

### H-2 (medio, arreglado en la v0.6). Un freno viejo no frenaba una caída nueva

**Qué pasa:**
- El freno se quita en `actualizar()` cuando el precio vuelve. `price()` no puede quitarlo, porque es una vista.
- Si el precio vuelve y nadie llama a `actualizar()`, el freno sigue con su hora antigua, y una caída posterior pasa al momento, sin freno ni exclusiva, con liquidación directa y la bonificación completa.

**Peor caso encontrado al arreglarlo:** el hueco del lunes. Si la bolsa cerraba con un freno puesto, el primer `actualizar()` de la apertura siguiente aceptaba el precio del hueco al momento, sin freno ni exclusiva, porque la ventana del freno viejo ya había pasado.

**Arreglo (v0.6):** un freno solo vale para el movimiento que vio.
- `actualizar()` apunta en `precioFreno` el último precio que ve durante el freno.
- `price()` revierte con `Frenado(0)` si el precio se ha movido más del 5 % desde ese precio, o si el freno lleva más de `GRACIA` segundos (15 minutos) acabado sin que nadie acepte el precio.
- En esos dos casos, el siguiente `actualizar()` pone un freno nuevo, con su ventana y su exclusiva, en vez de aceptar el precio.
- Un evento corporativo no caduca: sigue esperando al guardián.
- El alimentador llama a `actualizar()` tras cada publicación (cada 0,2 % de movimiento), así que una caída que sigue en pasos pequeños no vuelve a empezar la ventana. Un salto de más del 5 % entre dos publicaciones sí la empieza de nuevo: es otro movimiento grande y tiene su propio freno.

### H-3 (bajo, arreglado en la v0.6). La subasta de la pre-liquidación seguía abierta tras recuperarse la posición

**Qué pasa:** la subasta sigue abierta hasta que alguien la cierra o caduca (30 minutos). Si la posición vuelve a la franja antes, la bonificación empieza ya en el 5 %, aunque nunca supera el 5 %.

**Arreglo (v0.6):**
- La bonificación del tiempo tiene como tope la de la curva original de Morpho a ese LTV (de `preLIF1` en el preLLTV a `preLIF2` en el LLTV). Una subasta vieja ya no da más que la PreLiquidation de Morpho. Cerca del preLLTV, el tope es bajo (un 1 % a un LTV del 46 % en el grupo C).
- Caducidad de 10 minutos en vez de 30.
- `cerrar()` sigue abierto a cualquiera; un keeper que cierre las subastas de posiciones sanas lo dejaría en nada.

### H-4 (alto en mainnet; aceptado en testnet). Una sola clave publica las dos fuentes de cada oráculo

**Qué pasa:** el alimentador es el dueño de las dos fuentes manuales (desde la v0.7, de las dos pizarras de precios, que son las fuentes de los 11 oráculos). Quien robe su clave del servidor podría poner cualquier precio, que el oráculo aceptaría tras el freno y la exclusiva (20 minutos).

**En testnet:** se acepta, porque los tokens no valen nada.

**En mainnet:**
- fuentes firmadas (Pyth, Chainlink o RedStone);
- nunca dos fuentes con la misma clave;
- al menos dos fuentes independientes.

### H-5 (medio en mainnet; aceptado en testnet). Un valor con una sola fuente real

**Qué pasa:** hasta la v0.6, Chainlink no tenía MSTR en Arbitrum, así que su precio solo venía de SODAX, y el oráculo de la plataforma acepta una sola fuente. Desde la v0.7, MSTR no tiene mercado. La revisión en vivo avisa de cualquier mercado sin feed de Chainlink (`npm run alimentador:fuentes` dice cuáles; SPCX es el candidato). Un precio erróneo y persistente de SODAX se daría por bueno pasados el freno y la exclusiva.

**En mainnet:** ningún mercado con una sola fuente. Sin dos fuentes, el mercado queda cerrado.

### H-6 (confianza). Lo que pueden hacer el guardián y el owner

- **El guardián:**
  - puede cerrar el oráculo, lo que para los préstamos y las liquidaciones sin límite de tiempo;
  - en un evento corporativo, puede elegir el multiplicador, siempre que el precio quede a menos del 5 % de la media. Podría hacer pasar una caída real de más del 45 % por un split.
- **El owner de Morpho:** puede poner una comisión de hasta el 25 % de los intereses. No toca fondos.
- **En mainnet:**
  - multifirma para los dos papeles;
  - cada acción del guardián registrada en HCS;
  - un plazo máximo para el cierre de emergencia.

### H-7 (informativo)

- **Grifo:** cualquiera puede crear cuentas y pedir una vez al día por cuenta (desde la v0.7, por cuenta y token). Solo afecta a testnet.
- **Fábricas:** cualquiera puede crear oráculos y pre-liquidaciones, pero la web solo usa las direcciones de `config.js`, que se generan desde el despliegue propio.
- **Emisor del token:** los tokens de SODAX tienen claves de administración y de emisión. `npm run datos` vigila sus claves y su suministro.
- **Hedera:** no hay mempool pública, así que no se puede adelantar a una transacción. La hora de cada transacción es la mediana de la de los nodos.

## Revisión del 13 de diciembre de 2026 (sobre la v0.7.0)

Revisión de un día, externa al código, sobre los contratos, las pruebas, los scripts y los datos de la v0.7.0. No es una auditoría y no sustituye a la revisión externa de antes de mainnet. No encontró ninguna forma de que alguien de fuera se lleve fondos, salte un permiso o deje la puerta de la exclusiva abierta. Sus pruebas están en `contracts/test/revision/Revision.t.sol`.

### R-1 (medio; para el periodo del concurso). Con deuda incobrable inevitable, la subasta no se aplica

**Dónde:** `LiquidadorSubasta.liquidar`, la rama en la que el liquidador se lleva toda la garantía.

**Qué pasa:**
- El arreglo de H-1 impide llevarse toda la garantía cuando alcanza con la bonificación de la subasta.
- Cuando no alcanza, el liquidador se lo lleva todo pagando valor / LIF, como en Morpho: la bonificación pasa a ser la LIF entera, y la deuda incobrable, deuda − valor / LIF en vez de deuda − valor / (1 + bonificación).
- Hay un escalón: en el segundo en que la bonificación de la subasta deja de cubrir la deuda, el premio salta a la LIF entera. Con pocos bots compensa esperar, y entonces gana el más rápido.

**Cifras** (`test_R1_*`, en tUSDC):

| Escenario | Tal cual: pierden los prestamistas / gana el bot | Devolviendo antes: pierden / gana |
|---|---|---|
| Grupo C, deuda 898, garantía 1.000, bonificación del 11,4 % | 28,43 / 130,43 | 0,33 / 102,33 |
| Grupo A, caída del 43,9 %, deuda 1.120, garantía 1.010, bonificación del 2 % | 223,62 / 113,62 | 129,67 / 19,67 |

**No es peor que Morpho: es igual.** Pero se puede mejorar sin tocar Morpho: el liquidador paga valor / (1 + bonificación). Primero devuelve a nombre del prestatario la parte que Morpho no cobraría (total − valor / LIF), y después liquida toda la garantía. Tras esa devolución la posición sigue siendo liquidable, porque 1 / LIF nunca es menor que el LLTV.

**Nota de las pruebas:** la parte B simula el arreglo abriendo la puerta en una llamada y liquidando en otra. En el modo aislado de forge (cada llamada, una transacción) el almacenamiento transitorio se borra entre llamadas, así que esas dos pruebas no se aíslan. El arreglo real lo hará todo en una sola transacción.

### R-2 (medio, diseño; antes de mainnet). Freno en escalera

**Dónde:** `H10XOracle._frenoVale` y `actualizar()`.

**Qué pasa:** desde la v0.6, un movimiento de más del 5 % respecto al último precio que vio el freno pone un freno nuevo. Contra un precio falso es lo correcto; en una caída real por tramos (pausas por volatilidad que reabren más abajo), el reloj vuelve a empezar en cada tramo. En la prueba (`test_R2_frenoEnEscalera`), seis tramos del 9 % cada 14 minutos dejan 85 minutos sin poder liquidar, y la posición pasa de un LTV del 49,9 % al 87,2 %, por encima de 1 / LIF.

**Qué haremos:** medirlo con velas de 1 minuto y, con dos fuentes firmadas que coinciden, poner un tope al tiempo frenado por episodio (por ejemplo, 30 minutos desde el primer freno) y valorar una ventana de 5 minutos. Solo junto con las dos fuentes obligatorias y el vigilante.

### R-3 (bajo; antes de mainnet). Split y movimiento de más del 5 % el mismo día

**Dónde:** `H10XOracle.ajustarMultiplicador`.

**Qué pasa:** el multiplicador nuevo solo se acepta si deja el precio a menos del 5 % de la media anterior. Con un split 10:1 y una caída real del 8 % ese día, el 10 se rechaza y uno falso, el 10,4, entra, y la garantía queda sobrevalorada un 4 % sin forma de corregirlo (`test_R3_splitConMovimientoElMismoDia`). Las otras salidas del guardián son aceptar el movimiento, que liquida a todo el mercado, o dejarlo cerrado.

**Qué haremos:** en mainnet, el multiplicador llega firmado desde la fuente y el guardián queda de respaldo, validando la razón del split (10:1, 1:10, 3:2…) en vez de la distancia a la media.

### R-4 (bajo; arreglado en la v0.7.1). Una fuente con la hora en el futuro contaba como fresca para siempre

**Dónde:** `H10XOracle._leer`: con una fecha por delante del bloque, la edad era 0.

**Qué pasaba:** con las pizarras no se podía dar (la hora la pone el bloque), pero un adaptador de Pyth o de Chainlink con un informe adelantado habría dado un precio que no caduca.

**Arreglo:** una fuente con la fecha más de `MAX_ADELANTO` (60 s) por delante del bloque no cuenta (`test_frescura_fechaFuturaNoCuenta`, `test_R4_horaFuturaYaNoCuenta`). Cambia el bytecode de H10XOracle y de FabricaOraculos, así que los 11 oráculos de testnet se renuevan.

**Relacionado, para el adaptador de Chainlink:** en las pizarras la hora la pone el bloque, así que la frescura mide que el alimentador está vivo, no la edad del dato. El adaptador firmado guardará la hora del propio informe.

### P-1 y A-1

- **P-1:** la campaña de invariantes casi no llegaba a las subastas (sección «Invariantes con estado»). Arreglado en la v0.7.1 con la campaña guiada y sus mínimos.
- **A-1:** el análisis de huecos medía la apertura contra el cierre anterior, y los grupos se definían y se comprobaban con la misma muestra, así que «ninguna apertura deja deuda incobrable» era cierto por construcción. Desde la v0.7.1, `npm run datos:huecos` mide además el mínimo del día y repite la regla fuera de muestra (calibrada con los años hasta 2021 y comprobada con los siguientes).

### Notas menores

- **La puerta:** el texto decía que se cierra antes de mover el primer token. No es exacto: `Morpho.liquidate` envía la garantía al contrato de subasta antes de llamar al callback, que es donde se cierra. Es seguro porque un token HTS no ejecuta código al moverse (lo que ya asegura el par del oráculo). Queda como condición para admitir garantías: tokens HTS, no contratos ERC-20 con código.
- **`aceptarMovimiento` no abre exclusiva:** tras una caída real de más del 45 % aceptada por el guardián, el precio vale para todos al momento y se liquida con la LIF entera, sin subasta. Va con H-6 (plazo y registro en HCS en mainnet).
- **`setAuthorization` es global:** quien activa la pre-liquidación autoriza a ese contrato en todo Morpho, no solo en su mercado. El contrato solo actúa en el suyo, pero la web lo dice, y es lo primero que debe mirar una revisión externa.

## Cómo repetirlo

```
bash scripts/seguridad.sh            # a fondo: unos minutos
bash scripts/seguridad.sh --rapida   # segundos
npm run seguridad:testnet            # solo la revisión en vivo
```
