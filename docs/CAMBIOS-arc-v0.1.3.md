# h10x-lend-arc v0.1.3 · 20 de diciembre de 2026

- `cuenta-nueva.mjs` no reconocía la salida de `cast wallet new --json` de Foundry 1.11 y no guardó nada. Ahora:
  - busca la dirección y la clave en la salida sin depender de su forma exacta (con o sin 0x, en una lista o en un objeto, con texto delante), y nunca toma una clave pública;
  - comprueba sin red que la clave es la de esa dirección (`scripts/lib/direccion.mjs`: clave pública con node:crypto y Keccak-256 propio, probado con vectores conocidos); si no coincide, no guarda nada;
  - si aun así no la reconoce, enseña la forma de la salida con cada valor cambiado por su longitud, para arreglarlo sin ver ninguna clave.
