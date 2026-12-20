# h10x-lend-arc v0.2.0 · 20 de diciembre de 2026

Despliegue de la plataforma en Arc testnet, como la v0.7 de Hedera testnet.

## Qué monta (`contracts/script/PlataformaArc.s.sol`)

- Morpho Blue y AdaptiveCurveIrm sin modificar (copia idéntica; Morpho no está en Arc testnet) con los LLTV de los cuatro grupos: A 62,5 %, B 55 %, C 50 % y fondos 77 %.
- Las 11 acciones de prueba (`AccionPrueba`, nuevo: ERC-20 de 8 decimales sin ganchos, dueño ni forma de crear más), con el USDC de Circle (0x3600…) como token del préstamo.
- Dos pizarras de precios (Chainlink y SODAX), cuyo único dueño es la cuenta del alimentador, y una fuente por valor en cada una (los mismos índices que en Hedera).
- Por valor: H10X Oracle de dos fuentes con los parámetros de la plataforma de Hedera (frescura de 15 min, acuerdo del 1,5 %, freno del 5 % durante 15 min, exclusiva de 5, gracia de 15, evento corporativo por encima del 45 %), mercado de Morpho y PreLiquidacionSubasta (del 0 % al 5 % en 5 min, caduca a los 10). El LiquidadorSubasta es compartido.
- Actualizador, Lente y GrifoPorToken con las acciones de prueba (una petición por token y día, fondos para 500). El USDC lo da el grifo de Circle.
- Liquidez de USDC en cada mercado (por defecto 1) y USDC para el gas del alimentador (por defecto 2).
- Comprueba todo lo creado y escribe las direcciones en `deployments/arc-testnet.json`.
- Los oráculos empiezan sin precio: Morpho no deja pedir prestado hasta que el alimentador (v0.3) publique y llame a `actualizar()`. Depositar sí funciona.

## Herramientas

- `scripts/cuenta-nueva.mjs --alimentador`: la cuenta del alimentador, aparte, en `.env.alimentador` (600). Solo puede publicar en sus pizarras.
- `scripts/instalar-arc-foundry.mjs`: Arc Foundry (arc-forge, arc-cast, arc-anvil), el Foundry de Circle que ejecuta el USDC de Arc como la red. Última versión de github.com/circlefin/arc-foundry, con su SHA-256 comprobado, en `~/.local/arc-foundry` y enlaces en `~/.local/bin`; no toca el Foundry normal.
- `scripts/desplegar.sh`: simula contra Arc testnet sin enviar nada; con `--enviar`, lo envía (`--slow`: una transacción detrás de otra). La clave la lee forge del `.env`; no pasa por la línea de órdenes.

## Pruebas

- `contracts/test/PlataformaArcScript.t.sol`: el script, ejecutado en local con un USDC de prueba en 0x3600… y el chain ID de Arc testnet (lo que monta, la liquidez, el gas del alimentador, los oráculos sin precio y el JSON), que solo funcione en Arc testnet, y `AccionPrueba`.
- `foundry.toml`: `script = "contracts/script"` y permisos de ficheros (leer `contracts/out`, escribir solo en `deployments/`). No cambia ningún bytecode.
