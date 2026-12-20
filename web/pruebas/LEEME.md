# Pruebas de la web en Chrome (Playwright)

La web servida con la CSP real de `lendingarc.caddy`, el RPC de Arc, SODAX, Iris (CCTP) y las wallets simuladas
(EIP-6963, WalletConnect y passkey). Comprueba cada transacción palabra a palabra (ABI).

```
npm i -g playwright            # y Chrome en /usr/bin/google-chrome (o CHROME=/ruta/al/chrome)
python3 web/generar-config.py web/pruebas/arc-testnet.json
node web/pruebas/probar.mjs
```

`arc-testnet.json` y `arc-testnet-v04.json` son despliegues de prueba (ids falsos); `generar-config.py` lee el segundo
porque está junto al primero.
