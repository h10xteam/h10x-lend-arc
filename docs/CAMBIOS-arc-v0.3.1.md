# h10x-lend-arc v0.3.1 · 20 de diciembre de 2026

- `scripts/verificar-contratos.mjs`: verifica en el explorador de Arc testnet (Blockscout) el código de los contratos del despliegue, también los que crearon las fábricas (oráculos, pre-liquidaciones, pizarras y fuentes).
  - Qué se creó y con qué initCode: del envío de forge (`broadcast/PlataformaArc.s.sol/5042002/run-latest.json`, con `additionalContracts`).
  - Qué contrato es: el artefacto de `contracts/out` cuyo bytecode de creación es el principio del initCode; el resto son los argumentos del constructor.
  - Entrada estándar de solc: de los metadatos de ese artefacto (via-IR, 999.999 runs, `bytecode_hash = none` y la EVM de cada perfil: `paris` para Morpho y el IRM) y de los fuentes del disco, comprobando su keccak256; si un fuente ha cambiado desde el despliegue, no se envía.
  - Envío por la API compatible con Etherscan de Blockscout (`codeformat=solidity-standard-json-input`), saltando los que ya están verificados. `--simular` enseña qué haría; `--solo 0x…`, una dirección. Con `EXPLORADOR=https://…` se usa otro explorador.
- Solo lee; no firma ni envía transacciones.
