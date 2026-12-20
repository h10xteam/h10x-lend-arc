# h10x-lend-arc v0.3.0 · 20 de diciembre de 2026

Alimentador de precios en Arc, portado de h10x-lend v0.7.1 (Hedera). La plataforma ya está desplegada en Arc testnet (v0.2.3); sin precios, los oráculos dan los mercados por cerrados.

## Qué hace (igual que en Hedera)

- Solo en sesión regular de la bolsa de Nueva York (calendario de festivos de la NYSE hasta 2027). Fuera de horario no escribe: los precios caducan a los 15 minutos y los mercados se cierran solos.
- Cada 30 s lee, fuera de la cadena y sin coste, Chainlink en Arbitrum (`latestRoundData` de los feeds «VALOR / USD») y la última vela de 1 minuto del oráculo de SODAX (`api.sodax.com`). SODAX no tiene que estar en Arc: se lee su API.
- Publica en una transacción por pizarra los precios que se han movido un 0,2 % o llevan 10 minutos sin publicarse, y llama a `actualizar()` por el Actualizador cuando un oráculo lo necesita (iniciar la media, freno, fin del freno, que la media no se quede atrás). El estado lo lee de la Lente.
- Un Chainlink de la sesión anterior solo vale si SODAX lo confirma (0,5 %); avisa si las dos fuentes se separan más del 1,5 %.

## Qué cambia en Arc

- Sin dependencias: `scripts/lib/evm.mjs` hace el RPC (con reintentos ante el límite del RPC público), la ABI de las cuatro funciones que se usan, RLP y la firma secp256k1 (RFC 6979, s baja) de transacciones EIP-1559. Antes de enviar, recupera el firmante de la propia firma y lo compara con la dirección de la clave; si no coincide, no envía.
- Gas en USDC de Arc: estima el gas de cada transacción; avisa con menos de 1 USDC y deja de escribir con menos de 0,1. No envía si la tarifa base pasa de 1.500 gwei (el precio caduca y el mercado se cierra solo).
- `--probar-firma`: una transacción de 0 USDC a sí mismo, para comprobar la firma en Arc a cualquier hora.
- `alimentador-recargar.mjs`: USDC para el gas, de la cuenta de despliegue a la del alimentador (también vale el grifo de Circle).
- `harc-infra/alimentador.sh`: unidad `harc-alimentador.service` con la caja completa de `/etc/harc/caja.conf`, `harc.slice` y los ajustes de `hlend-alimentador.service`.

## Pruebas

`scripts/pruebas-alimentador.mjs`, sin red: vector oficial de EIP-155 byte a byte, 40 firmas al azar verificadas con node:crypto (OpenSSL) y con recuperación del firmante, estructura EIP-1559 con el chain ID de Arc, RLP y ABI, y todas las pruebas del alimentador de Hedera (horario, regla, conversiones, fuentes simuladas, pizarras, Lente y `actualizar()`). Además se ha probado el bucle completo contra un Arc, un Arbitrum y un SODAX simulados: publica en las dos pizarras y llama a `actualizar()` con el firmante correcto, y en fin de semana no escribe.

## Para mainnet (no en esta versión)

Las garantías serían los tokens que lleguen a Arc (xStocks, Dinari…), no los de Robinhood que cotiza SODAX; el precio de referencia sería Chainlink leído en Arc (Data Feeds o Data Streams) en lugar de un alimentador propio.
