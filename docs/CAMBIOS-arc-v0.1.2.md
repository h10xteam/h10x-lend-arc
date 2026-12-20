# h10x-lend-arc v0.1.2 · 20 de diciembre de 2026

- Primera pasada en el VPS (usuario `harc`, con su caja): compila, los 15 contratos heredados dan la misma huella que en Hedera y pasan las 112 pruebas de forge (las 115 funciones; las cuatro invariantes cuentan como una).
- `contracts/huellas.json` fija ya las huellas de los tres contratos nuevos de Arc (LiquidadorSubasta, PreLiquidacionSubasta y FabricaPreLiquidacion), tal como salieron en esa pasada.
- Cuenta de despliegue de Arc testnet, sin dependencias de npm:
  - `scripts/cuenta-nueva.mjs`: la clave la genera `cast wallet new` dentro de la caja y va a `.env` (600, no sobrescribe uno que exista); solo se enseña la dirección;
  - `scripts/cuenta-ver.mjs`: comprueba que el RPC es Arc testnet y enseña el saldo de USDC (nativo y ERC-20) y las transacciones enviadas. Solo lee;
  - `scripts/lib/env.mjs`: se niega a leer un `.env` que no tenga permisos 600 o que no sea de testnet.
- El USDC de testnet es el del grifo de Circle (faucet.circle.com), con un límite por dirección y por red que enseña el propio grifo.
