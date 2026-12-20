#!/usr/bin/env bash
# Despliega la plataforma de H10X Lend en Arc TESTNET (contracts/script/PlataformaArc.s.sol), dentro de la caja:
#   harc-shell 'bash scripts/desplegar.sh'            → simula contra Arc testnet, sin enviar nada
#   harc-shell 'bash scripts/desplegar.sh --enviar'   → lo envía
#   harc-shell 'bash scripts/desplegar.sh --reanudar' → si el envío se cortó (p. ej. sin USDC), envía lo que faltó
#   harc-shell 'bash scripts/desplegar.sh --reponer'  → repone la liquidez de mercados cuyo supply falló y el gas del
#                                                        alimentador (lo que --reanudar no repite)
# Opcional: LIQUIDEZ_USDC (USDC por mercado; por defecto 1) y GAS_ALIMENTADOR_USDC (USDC para el gas del
# alimentador; por defecto 2). Ejemplo: harc-shell 'LIQUIDEZ_USDC=1 bash scripts/desplegar.sh'
# Usa Arc Foundry (arc-forge), que ejecuta el USDC de Arc como la red; con FORGE=forge, el Foundry normal.
set -euo pipefail
cd "$(dirname "$0")/.."
for d in "$HOME/.foundry/bin" "$HOME/.local/node/bin" "$HOME/.local/bin"; do [ -d "$d" ] && PATH="$d:$PATH"; done
if [ "$(id -u)" -eq 0 ]; then echo "No lo ejecutes como root: usa harc-shell."; exit 1; fi

FORGE="${FORGE:-arc-forge}"
command -v "$FORGE" >/dev/null || { echo "Falta $FORGE. Instálalo con: node scripts/instalar-arc-foundry.mjs"; exit 1; }

for f in .env .env.alimentador; do
  [ -f "$f" ] || { echo "Falta $f. Cuentas: node scripts/cuenta-nueva.mjs y node scripts/cuenta-nueva.mjs --alimentador"; exit 1; }
  [ "$(stat -c %a "$f")" = "600" ] || { echo "$f tiene que tener permisos 600 (chmod 600 $f)."; exit 1; }
  grep -qx 'ARC_RED=testnet' "$f" || { echo "$f no es de Arc testnet."; exit 1; }
done
RPC="$(grep -m1 '^ARC_RPC=' .env | cut -d= -f2-)"
ALIMENTADOR="$(grep -m1 '^ARC_CUENTA=' .env.alimentador | cut -d= -f2-)"
[[ "$ALIMENTADOR" =~ ^0x[0-9a-fA-F]{40}$ ]] || { echo "No encuentro la dirección del alimentador en .env.alimentador."; exit 1; }

LIQ="${LIQUIDEZ_USDC:-1}"
GAS="${GAS_ALIMENTADOR_USDC:-2}"
[[ "$LIQ" =~ ^[0-9]+$ && "$GAS" =~ ^[0-9]+$ ]] || { echo "LIQUIDEZ_USDC y GAS_ALIMENTADOR_USDC son USDC enteros."; exit 1; }
export ARC_ALIMENTADOR="$ALIMENTADOR"
export ARC_LIQUIDEZ_USDC="$((LIQ * 1000000))"
export ARC_USDC_ALIMENTADOR="${GAS}000000000000000000"
# ARC_CLAVE la lee forge del .env (lo carga solo); no pasa por la línea de órdenes.

# Antes de enviar: que la cuenta de despliegue tenga al menos $1 USDC (así un envío no se vuelve a cortar a medias).
saldo_minimo() {
  local cuenta
  cuenta="$(grep -m1 '^ARC_CUENTA=' .env | cut -d= -f2-)"
  node --input-type=module -e '
    const [rpc, cuenta, minimo] = process.argv.slice(1);
    const r = await fetch(rpc, { method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "eth_getBalance", params: [cuenta, "latest"] }) });
    const saldo = Number(BigInt((await r.json()).result) / 10n ** 12n) / 1e6;
    console.log(`Cuenta de despliegue ${cuenta}: ${saldo.toFixed(2)} USDC`);
    if (saldo < Number(minimo)) {
      console.log(`Hacen falta al menos ${minimo} USDC. Pide 20 en https://faucet.circle.com (Arc testnet) para esa cuenta y repite.`);
      process.exit(1);
    }' "$RPC" "$cuenta" "$1"
}

RED=()
if "$FORGE" script --help 2>/dev/null | grep -q -- '--network'; then RED=(--network arc); fi
mkdir -p deployments

echo "Arc testnet · $FORGE · liquidez $LIQ USDC por mercado (11) · $GAS USDC para el alimentador $ALIMENTADOR"
if [ "${1:-}" = "--reanudar" ]; then
  [ -e deployments/arc-testnet.json ] || { echo "No hay ningún envío que reanudar: bash scripts/desplegar.sh --enviar"; exit 1; }
  saldo_minimo "${MIN_USDC:-10}"
  # forge no guarda el recibo de una transacción fallida y al reanudar la reintenta con un nonce ya usado.
  node scripts/quitar-fallidas.mjs
  # Si forge vuelve a ejecutar el script, las direcciones que calcule no son las enviadas: que no pise arc-testnet.json.
  export ARC_SALIDA=deployments/arc-testnet.reanudar.json ARC_REANUDAR=true
  "$FORGE" script contracts/script/PlataformaArc.s.sol:PlataformaArc --rpc-url "$RPC" "${RED[@]}" --broadcast --slow --resume
  echo
  echo "Comprueba en la red que está todo: node scripts/comprobar-despliegue.mjs"
elif [ "${1:-}" = "--reponer" ]; then
  [ -e deployments/arc-testnet.json ] || { echo "No hay despliegue: bash scripts/desplegar.sh --enviar"; exit 1; }
  saldo_minimo "${MIN_USDC:-1}"
  "$FORGE" script contracts/script/ReponerLiquidez.s.sol:ReponerLiquidez --rpc-url "$RPC" "${RED[@]}" --broadcast --slow
  echo
  echo "Comprueba en la red que está todo: node scripts/comprobar-despliegue.mjs"
elif [ "${1:-}" = "--enviar" ]; then
  if [ -e deployments/arc-testnet.json ]; then
    echo "Ya hay un despliegue en deployments/arc-testnet.json. Si el envío se cortó a medias: bash scripts/desplegar.sh --reanudar"
    exit 1
  fi
  export ARC_SALIDA=deployments/arc-testnet.json
  "$FORGE" script contracts/script/PlataformaArc.s.sol:PlataformaArc --rpc-url "$RPC" "${RED[@]}" --broadcast --slow
  echo
  echo "Direcciones en deployments/arc-testnet.json. Compruébalo en la red: node scripts/comprobar-despliegue.mjs"
else
  export ARC_SALIDA=deployments/arc-testnet.simulacion.json
  "$FORGE" script contracts/script/PlataformaArc.s.sol:PlataformaArc --rpc-url "$RPC" "${RED[@]}"
  echo
  echo "Solo simulado: no se ha enviado nada. Si lo de arriba está bien: bash scripts/desplegar.sh --enviar"
fi
