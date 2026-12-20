# h10x-lend-arc v0.2.3 · 20 de diciembre de 2026

- `--reanudar` se paraba con «EOA nonce changed unexpectedly. Expected 64 got 65»: forge no guarda el recibo de una transacción minada pero fallida (el `supply` sin saldo), así que al reanudar la vuelve a enviar con un nonce ya usado.
- `scripts/quitar-fallidas.mjs` (lo ejecuta `--reanudar` antes de forge): quita del envío guardado las transacciones cuyo nonce ya ha usado la red, solo si la siguiente que queda es justo la que espera la red, y deja copia de los ficheros de forge (`run-latest.json.antes-…`). Dice cuáles quita y si fallaron; lo que no se hizo por un `supply` fallido lo repone `--reponer`.
