# h10x-lend-arc v0.3.3 · 20 de diciembre de 2026

- El explorador de Arc testnet verificó Morpho y AdaptiveCurveIrm y después siguió contestando HTTP 429 durante minutos, aun yendo despacio.
- `verificar-contratos.mjs --sourcify`: la misma entrada estándar de solc, enviada a Sourcify (API v2), que admite Arc testnet (chain ID 5042002) con trazas. Se le pasa además la transacción que creó cada contrato (la del propio contrato o la de la fábrica que lo creó). Salta los ya verificados en Sourcify y espera cada trabajo hasta 3 min. Resultado legible en `https://repo.sourcify.dev/5042002/<dirección>`.
- Sin `--sourcify`, igual que la v0.3.2 (Blockscout).
