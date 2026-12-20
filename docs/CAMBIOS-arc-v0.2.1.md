# h10x-lend-arc v0.2.1 · 20 de diciembre de 2026

- El primer envío a Arc testnet se cortó a mitad de los mercados por falta de USDC: el gas costó unos 278 gwei, mucho más de lo previsto (cada mercado, unos 1,35 USDC de gas más su liquidez).
- `scripts/desplegar.sh --reanudar`: envía lo que faltó del último envío (`--resume` de forge), con las mismas variables y la misma red.
- `scripts/comprobar-despliegue.mjs`: comprueba en la red, solo leyendo, que todo lo de `deployments/arc-testnet.json` existe: contratos, mercados creados en Morpho con su liquidez, oráculos con el LiquidadorSubasta, pizarras del alimentador y USDC para su gas.
- `PlataformaArc.s.sol`: con `ARC_REANUDAR=true` no comprueba el saldo inicial (lo ya enviado no se vuelve a pagar). Al reanudar, si forge vuelve a ejecutar el script, escribe en `deployments/arc-testnet.reanudar.json` para no pisar las direcciones reales de `arc-testnet.json`. Los contratos desplegados no cambian (mismas huellas).
