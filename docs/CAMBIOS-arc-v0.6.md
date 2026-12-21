# H10X Lend en Arc · v0.6: keeper de liquidaciones y mercado de demostración

## Qué trae

- **Keeper de liquidaciones** (`scripts/keeper.mjs`, reglas puras en `scripts/lib/keeper.mjs`). El liquidador de
  referencia de la plataforma, de código abierto. Firma con una segunda wallet de Circle (controlada por el
  desarrollador) en el mismo conjunto que la del agente protector. Cada 15 s:
  - descubre prestatarios por los eventos `Borrow` de Morpho (ventanas de registros adaptables, estado en
    `deployments/keeper-estado.json`);
  - en la franja de pre-liquidación (entre preLLTV y LLTV) abre la subasta holandesa de `PreLiquidacionSubasta`, espera
    a que la bonificación llegue al 1 % y devuelve el 99 % del límite de cierre lineal;
  - tras una caída brusca espera al final del freno del oráculo y, en la exclusiva, liquida por `LiquidadorSubasta`
    (bonificación que sube desde el 0,5 %; el resto de la garantía vuelve al prestatario). Si la bonificación ya no
    cabe en la garantía, incauta toda la garantía para no dejar deuda incobrable;
  - fuera de la exclusiva, `Morpho.liquidate` con su LIF;
  - antes de enviar: saldo del token de préstamo, `approve` si hace falta y simulación con `eth_call`.
  `node scripts/keeper.mjs --simular` hace una vuelta que dice qué haría, sin enviar nada.
- **Mercado de demostración** (`contracts/script/DemoArc.s.sol`): tDEMO con `FuenteManual` (solo la cuenta de
  despliegue fija el precio), oráculo con freno de 2 min y exclusiva de 3 min, mercado en USDC con LLTV 62,5 %,
  su pre-liquidación, 7 USDC de liquidez y una posición de ejemplo (1 tDEMO a 10 $ y 5,6 USDC de deuda, LTV 56 %).
- **`scripts/demo.mjs`**: `estado | bajar <pct> | subir <pct> | precio <usd> | reset | seguir [min]`. Cada cambio
  fija el precio, llama a `actualizar()` y sigue la posición cada 20 s. `reset` vuelve a 1 tDEMO y 5,6 USDC.
- **Pruebas:** `contracts/test/Demo.t.sol` (el mercado de la demo con sus parámetros: bajada del 3 % → pre-liquidación
  al 1,2 %; caída del 15 % → freno, exclusiva y subasta por debajo de la LIF) y `scripts/pruebas-keeper.mjs` (cada
  decisión, la aritmética, las codificaciones y los ids de los mercados desplegados).
- **Servicio:** `scripts/keeper.sh` y, en harc-infra, `keeper.sh` (instala `harc-keeper.service` con la misma caja que
  el alimentador y el agente).
- `node scripts/agente-circle.mjs keeper` crea la wallet del keeper (`KEEPER_WALLET_ID` y `KEEPER_WALLET_ADDRESS` en
  `.env.agente`); si ya existe, enseña su saldo.
- `verificar-contratos.mjs` también lee el envío de `DemoArc.s.sol`.
- **Web v0.6:** el mercado de demostración sale con la etiqueta «Demo · precio manual», su fuente «Precio manual
  (demo)», una nota y la dirección del keeper; no está en el grifo. Caché `v=10`.

## Pasos (en harc-shell salvo el servicio)

1. Compilar necesita memoria: como root, `systemctl set-property --runtime harc.slice MemoryHigh=6G MemoryMax=8G`
   y, al acabar, `systemctl revert harc.slice`.
2. `bash scripts/desplegar-demo.sh` (simula) y `bash scripts/desplegar-demo.sh --enviar`. Unos 9 USDC en la cuenta.
3. `node scripts/verificar-contratos.mjs --sourcify`.
4. `node scripts/agente-circle.mjs keeper` y 20 USDC del grifo de Circle a la dirección que dé.
5. `node scripts/keeper.mjs --simular`; luego, como root, `sudo bash harc-infra/keeper.sh --yes`.
6. Web: `python3 generar-config.py …/deployments/arc-testnet.json` (lee `arc-testnet-demo.json` y
   `keeper-estado.json`).
7. Demo: `node scripts/demo.mjs bajar 4.5` (pre-liquidación al 1 % al cabo de un minuto) o `bajar 15` (freno y
   subasta); `reset` para repetir.

## v0.6.1

- La subasta de pre-liquidación nunca da más que la curva fija para ese LTV: con un 3 % la posición entra justo en la
  franja y el tope es el 0,23 %. El keeper esperaba siempre al 1 % y ahí no habría actuado nunca; ahora pre-liquida al
  llegar al tope si queda por debajo de su mínimo (`toleranciaTope`, 0,001 %).
- `Demo.t.sol`: la bajada del 3 % (en el tope) y la del 4,5 % (al 1 % al minuto), y sin tildes en los textos de las
  pruebas (solc no las admite fuera de `unicode"..."`).

## v0.6.2

- El keeper buscaba prestatarios en ventanas de 50.000 bloques, y el RPC de Arc no da registros de más de 10.000 por
  consulta: tras los errores bajaba a 6.250 y recorría 2 millones de bloques sin decir nada. Ahora empieza en el bloque
  del despliegue de la plataforma (el primer recibo de `broadcast/PlataformaArc.s.sol`), pide tramos de 9.999 bloques,
  enseña el avance cada 10 s y, como servicio, guarda lo leído tramo a tramo (un reinicio sigue donde se quedó).
  `KEEPER_DESDE_BLOQUE` en `.env.agente` sigue mandando si está.
- El RPC público de Arc corta con HTTP 429 si se le piden muchos registros seguidos (la simulación paró así). Ahora hay
  400 ms entre consultas y, ante un 429, espera 20 s y repite el mismo tramo. `--simular` también guarda lo leído en
  `keeper-estado.json`, así que el servicio arranca desde ahí. Opcional: `KEEPER_RPC` en `.env.agente` para usar otro
  RPC de Arc testnet (dRPC, Blockdaemon…) y no compartir el límite con el alimentador y el agente.

## v0.6.3

- `demo.mjs` enseña cada acción del keeper una sola vez mientras sigue la posición (antes repetía la última en cada
  lectura) y, tras `bajar`, `subir`, `precio` o `reset`, no repite las de ensayos anteriores; `estado` sí las enseña.
