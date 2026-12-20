# H10X Lend en Arc · v0.3.3

Mercado de préstamos en Arc para pedir USDC con acciones tokenizadas como garantía, sobre Morpho Blue sin modificar.

**Estado:** plataforma desplegada en Arc testnet el 20/12/2026 (11 mercados; direcciones en `deployments/arc-testnet.json`). v0.3: alimentador de precios portado de Hedera. Revisado por el equipo.

## Qué es

- **Núcleo:** Morpho Blue sin modificar. Cada acción es un mercado aislado (acción / USDC). En mainnet, la idea es usar el Morpho oficial de Arc (ver los LLTV en `docs/ARC.md`); en testnet, una copia idéntica, porque Morpho no está desplegado en Arc testnet.
- **H10X Oracle:** no pone precios. Combina de 1 a 3 fuentes independientes y aplica cinco reglas:
  - rechaza los precios viejos;
  - rechaza las fuentes en desacuerdo;
  - retrasa los saltos grandes con un freno;
  - nunca acepta un split solo;
  - tras una caída, da unos minutos de exclusiva a la subasta.
- **Liquidaciones a la holandesa:** la bonificación del liquidador sube con el tiempo y gana quien se conforma con menos. El resto vuelve al prestatario:
  - `PreLiquidacionSubasta`, entre el preLLTV y el LLTV;
  - `LiquidadorSubasta`, tras una caída brusca.
- **USDC de Arc:** es el token que se presta y con el que se liquida, por su interfaz ERC-20 (6 decimales). El gas también se paga en USDC.

## Trabajo previo y trabajo nuevo

**Antes de este repositorio**, en h10x-lend (Hedera), hasta la v0.7.1 (diciembre de 2026):

- Morpho en Hedera;
- H10X Oracle;
- grupos de garantía con 85.280 aperturas de bolsa;
- subastas;
- plataforma de testnet de 11 mercados;
- revisión de seguridad.

**Nuevo en Arc (v0.1.0):**

- contratos sin HTS;
- regla de seguridad de la puerta para tokens ERC-20;
- pruebas de la lista de bloqueo del USDC;
- huellas comparadas con la versión revisada en Hedera.

Detalle en `docs/CAMBIOS-arc-v0.1.0.md` y `docs/ARC.md`.

## Ficheros

- `contracts/src/`: oráculo, fuentes, subastas y plataforma (fábricas, pizarras de testnet, Actualizador, grifo, Lente).
- `contracts/vendor/morpho-blue/`: copia sin modificar de Morpho Blue (commit `eea7831`). Ver `VENDOR.md`.
- `contracts/test/`: 118 funciones de prueba (unitarias, fuzzing, ataques, invariantes, las de Arc y la del script de despliegue).
- `contracts/script/PlataformaArc.s.sol`: despliegue de la plataforma en Arc testnet; `ReponerLiquidez.s.sol`, lo que un envío cortado deja a medias.
- `scripts/alimentador*.mjs`: alimentador de precios (Chainlink en Arbitrum y SODAX, fuera de la cadena → pizarras de Arc → actualizar()). Sin dependencias: `scripts/lib/evm.mjs` firma las transacciones EIP-1559 (probada con el vector oficial de EIP-155 y contra node:crypto).
- `docs/ARC.md`: diferencias con Hedera, seguridad de la puerta, LLTV del Morpho oficial y fuentes de precio.
- `docs/hedera/`: diseño y revisión de la versión de Hedera. Siguen valiendo para el oráculo y las subastas.

## Dónde se ejecuta

En el VPS, aislado de los demás proyectos con el paquete `harc-infra`: usuario `harc` sin privilegios, con la misma caja de systemd que `hlend` (no ve otros `/home`, `/root`, otros procesos ni los puertos locales; memoria y CPU limitadas). Todo se ejecuta con `harc-shell`, nunca como root.

## Pasos (como root, todo pasa dentro de la caja)

```
harc-shell 'bash scripts/instalar-herramientas.sh'   # Node y Foundry solo para harc (la primera vez)
harc-shell 'bash scripts/preparar.sh'                # forge-std fijado, compilación, huellas y pruebas
harc-shell 'bash scripts/seguridad.sh'               # campaña larga de seguridad
```

Cuenta de despliegue de testnet (la clave se genera dentro de la caja y va a `.env`, con permisos 600; nunca se imprime):

```
harc-shell 'node scripts/cuenta-nueva.mjs'   # enseña solo la dirección
harc-shell 'node scripts/cuenta-ver.mjs'     # saldo de USDC en Arc testnet
```

Despliegue de la plataforma en Arc testnet (como la v0.7 de Hedera: 11 mercados, oráculos de dos pizarras, subastas, grifo y Lente):

```
harc-shell 'node scripts/cuenta-nueva.mjs --alimentador'   # cuenta del alimentador, dueña de las pizarras (.env.alimentador)
harc-shell 'node scripts/instalar-arc-foundry.mjs'          # arc-forge: el Foundry de Circle con el USDC de Arc
harc-shell 'bash scripts/desplegar.sh'                      # simula contra Arc testnet, sin enviar nada
harc-shell 'bash scripts/desplegar.sh --enviar'             # lo envía; direcciones en deployments/arc-testnet.json
```

Alimentador de precios (v0.3). Lee Chainlink (Arbitrum) y SODAX por sus API públicas, publica en las dos pizarras de Arc y llama a actualizar(), solo con la bolsa de Nueva York abierta. Paga el gas en USDC con la cuenta del alimentador:

```
harc-shell 'node scripts/pruebas-alimentador.mjs'              # pruebas sin red (firma, reglas, horario)
harc-shell 'node scripts/alimentador-fuentes.mjs'              # elige y comprueba las fuentes → deployments/alimentador-fuentes.json
harc-shell 'node scripts/alimentador.mjs --simular'            # una vuelta que solo lee y dice qué haría
harc-shell 'node scripts/alimentador.mjs --probar-firma'       # 0 USDC a sí mismo: comprueba la firma en Arc
harc-shell 'node scripts/alimentador-recargar.mjs 5'           # USDC para su gas, desde la cuenta de despliegue
sudo bash harc-infra/alimentador.sh --yes                       # harc-alimentador.service (en su caja)
```

Código verificado en el explorador (v0.3.1): identifica cada contrato del despliegue por su bytecode, saca los argumentos del constructor del envío de forge y la entrada de solc de los metadatos de la compilación, y lo manda a Blockscout:

```
harc-shell 'node scripts/verificar-contratos.mjs --simular'    # qué verificaría, sin enviar nada
harc-shell 'node scripts/verificar-contratos.mjs'              # verifica en el explorador los que falten
harc-shell 'node scripts/verificar-contratos.mjs --sourcify'   # o en Sourcify, si el explorador limita
```

## Código de terceros y licencias

- `Morpho.sol`: GPL-2.0-or-later. El resto de Morpho: MIT, salvo la `SafeTransferLib` de la PreLiquidation original (AGPL-3.0-only, de Solmate).
- `PreLiquidacionSubasta.sol` está basada en `PreLiquidation.sol` (MIT); los cambios van en su cabecera.
- Código propio: GPL-2.0-or-later.

Morpho, Chainlink y Pyth son tecnología que usamos, no socios.
