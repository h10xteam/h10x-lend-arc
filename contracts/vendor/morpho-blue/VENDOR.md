# Copia de Morpho Blue (sin modificar)

- Origen: https://github.com/morpho-org/morpho-blue
- Commit: `eea7831dcf8523fb49a88a37c7a9319996d08067` (11-dic-2026)
- Copiado: `src/Morpho.sol`, `src/interfaces/`, `src/libraries/`, `src/periphery/adaptive-curve-irm/` y `src/periphery/pre-liquidation/`, más `LICENSE` y `LICENSE-MIT`.
- Ningún fichero se ha modificado. La variante para HTS de la PreLiquidation vive fuera de esta carpeta (`contracts/src/hts/`).

## Licencias

- `src/Morpho.sol`: GPL-2.0-or-later (ver `LICENSE`). Desde el 15-jul-2026 (commit `b701ffe`) el repositorio ya no ofrece la opción BUSL.
- `src/periphery/pre-liquidation/libraries/SafeTransferLib.sol`: AGPL-3.0-only (adaptada de Solmate).
- El resto de ficheros copiados: MIT (ver `LICENSE-MIT`).

## Lógica

La lógica de `Morpho.sol` en este commit es la misma que en la etiqueta `v1.0.0`: entre las dos solo cambian la cabecera de licencia y saltos de línea (`git diff -w v1.0.0 eea7831 -- src/Morpho.sol`).

## Cómo comprobar la copia

```
git clone https://github.com/morpho-org/morpho-blue /tmp/morpho-blue
git -C /tmp/morpho-blue checkout eea7831dcf8523fb49a88a37c7a9319996d08067
diff -r /tmp/morpho-blue/src/periphery/adaptive-curve-irm contracts/vendor/morpho-blue/src/periphery/adaptive-curve-irm
diff -r /tmp/morpho-blue/src/periphery/pre-liquidation contracts/vendor/morpho-blue/src/periphery/pre-liquidation
diff -r /tmp/morpho-blue/src/libraries contracts/vendor/morpho-blue/src/libraries
diff -r /tmp/morpho-blue/src/interfaces contracts/vendor/morpho-blue/src/interfaces
diff /tmp/morpho-blue/src/Morpho.sol contracts/vendor/morpho-blue/src/Morpho.sol
```

Sin salida = copia idéntica.

## Compilación

La misma que usa Morpho en ese commit (ver `foundry.toml` en la raíz): via-IR, optimizador con 999.999 runs y `bytecode_hash = none`; solc 0.8.19 y EVM paris para `Morpho.sol` y el IRM; solc 0.8.27 y EVM cancun para la PreLiquidation. `npm run huellas` comprueba que el bytecode es el revisado.
