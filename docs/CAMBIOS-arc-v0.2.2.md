# h10x-lend-arc v0.2.2 · 20 de diciembre de 2026

- Al reanudar sin haber recargado la cuenta (0,57 USDC), el `supply` de 1 USDC de un mercado falló con `transferFrom reverted`. `--resume` no repite una transacción fallida, así que ese mercado queda sin liquidez.
- `contracts/script/ReponerLiquidez.s.sol` y `desplegar.sh --reponer`: repone la liquidez de los mercados creados que no la tienen y el USDC del gas del alimentador si no tiene nada. Si no falta nada, no envía nada.
- `desplegar.sh --reanudar` y `--reponer` comprueban antes el saldo de la cuenta de despliegue (10 y 1 USDC; `MIN_USDC` lo cambia) y paran con el enlace del faucet si no llega.
- `comprobar-despliegue.mjs`: va más despacio y repite cuando el RPC público limita las peticiones; muestra el saldo de la cuenta de despliegue y dice si toca `--reanudar` o `--reponer`.
- `_par` del script de despliegue pasa a `pure` (quita el aviso del compilador). Los contratos desplegados no cambian.
