# h10x-lend-arc v0.1.0 · 20 de diciembre de 2026

Primer paquete del proyecto en Arc: los contratos de h10x-lend v0.7.1 (Hedera) sin lo propio de HTS, con sus pruebas adaptadas. Aún no hay scripts de despliegue ni web para Arc (v0.2 y v0.3, ver docs/ARC.md).

## Contratos

- **LiquidadorSubasta**
  - `prepararToken` ya no asocia nada: solo autoriza a Morpho con `type(uint256).max`;
  - rechaza una dirección sin código, que antes habría quedado marcada como preparada;
  - fuera las constantes de HTS y el error `AsociacionFallida`;
  - el comentario de la puerta explica la regla de Arc: garantía sin ganchos de transferencia (docs/ARC.md).
- **PreLiquidacionSubasta**
  - autoriza a Morpho en el constructor, como la PreLiquidation original;
  - fuera `prepareHts()`, `htsReady` y los errores `HtsAssociationFailed`, `HtsApproveFailed` y `HtsNotReady`;
  - nuevo error `AutorizacionFallida()` si el token del préstamo no tiene código o rechaza la autorización.
- **Fuera:** `PreLiquidationHTS` (la original de Morpho funciona con ERC-20) y `Grifo` (plataforma v0.5; queda `GrifoPorToken`).
- **Sin cambios de código:** H10X Oracle, las fuentes, las pizarras, las fábricas de oráculos y pizarras, el Actualizador, el GrifoPorToken y la Lente. Solo cambian comentarios.
- `FabricaPreLiquidacion` cambia de bytecode porque crea la `PreLiquidacionSubasta` nueva.

## Pruebas

De 131 a 115 funciones de prueba:

- **Fuera (21):**
  - las 12 de la variante HTS (`PreLiquidacion.t.sol`);
  - las 9 de la plataforma v0.5 (`Plataforma.t.sol`).
- **Nuevas (5)**, en `contracts/test/seguridad/Arc.t.sol`:
  - con el prestatario bloqueado en USDC, la subasta y la pre-liquidación siguen funcionando;
  - un liquidador bloqueado no impide que entre otro;
  - las autorizaciones a Morpho;
  - token del préstamo sin código.
- **Token de prueba:** `TokenHtsPrueba` y el precompilado falso de HTS dan paso a `TokenArcPrueba`, un ERC-20 sin ganchos con las reglas del USDC de Arc: lista de bloqueo, la autorización se descuenta siempre y no se puede enviar a la dirección 0.
- **Pruebas reescritas:**
  - el fallo de asociación en `prepararToken` pasa a ser la dirección sin código;
  - `HtsNotReady` pasa a ser la autorización en el constructor;
  - el grifo «sin asociar» pasa a ser «transferencia que falla» (cuenta bloqueada).
- **Resto:** las mismas pruebas, sin las líneas de asociación.

## Huellas

`node scripts/huellas.mjs` (o `npm run huellas`) después de `forge build`:

- los 15 contratos que no cambian, Morpho y el IRM incluidos, tienen que dar la misma huella que en Hedera;
- enseña las huellas nuevas de LiquidadorSubasta, PreLiquidacionSubasta y FabricaPreLiquidacion, para apuntarlas cuando estén revisadas.

## Cómo comprobarlo

En el VPS, como el usuario del proyecto:

```
bash scripts/preparar.sh       # forge-std fijado, compilación, huellas y pruebas
bash scripts/seguridad.sh      # campaña larga: invariantes, fuzzing, modo aislado y huellas
```

Si algo no compila o una prueba falla, pegad la salida tal cual.
