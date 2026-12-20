#!/usr/bin/env bash
# v0.4 sobre la plataforma ya desplegada: EscudoH10X, fuente del euro y 4 mercados de préstamo en EURC.
#   harc-shell 'bash scripts/desplegar-v04.sh'           → simula (no envía nada)
#   harc-shell 'bash scripts/desplegar-v04.sh --enviar'  → lo envía y escribe deployments/arc-testnet-v04.json
# Opcional en .env: ARC_CHAINLINK_EURUSD=0x… (un feed EURC/USD o EUR/USD de Chainlink en Arc testnet; compruébalo
# antes con node scripts/chainlink-arc.mjs 0x…). Sin él, el euro lo publica el alimentador en la pizarra Chainlink.
# Necesita EURC en la cuenta de despliegue (faucet.circle.com, Arc Testnet, EURC) y unos 3 USDC de gas.
set -euo pipefail
cd "$(dirname "$0")/.."
for d in "$HOME/.foundry/bin" "$HOME/.local/node/bin" "$HOME/.local/bin"; do [ -d "$d" ] && PATH="$d:$PATH"; done
if [ "$(id -u)" -eq 0 ]; then echo "No lo ejecutes como root: usa harc-shell."; exit 1; fi

FORGE="${FORGE:-arc-forge}"
command -v "$FORGE" >/dev/null || { echo "Falta $FORGE. Instálalo con: node scripts/instalar-arc-foundry.mjs"; exit 1; }
[ "$(stat -c %a .env 2>/dev/null)" = "600" ] || { echo ".env tiene que existir con permisos 600."; exit 1; }
grep -qx 'ARC_RED=testnet' .env || { echo ".env no es de Arc testnet."; exit 1; }
[ -f deployments/arc-testnet.json ] || { echo "Falta deployments/arc-testnet.json (la plataforma v0.2/v0.3)."; exit 1; }
RPC="$(grep -m1 '^ARC_RPC=' .env | cut -d= -f2-)"
FEED="$(grep -m1 '^ARC_CHAINLINK_EURUSD=' .env | cut -d= -f2- || true)"
if [ -n "$FEED" ]; then
  [[ "$FEED" =~ ^0x[0-9a-fA-F]{40}$ ]] || { echo "ARC_CHAINLINK_EURUSD no es una dirección."; exit 1; }
  export ARC_CHAINLINK_EURUSD="$FEED"
  echo "Euro: feed de Chainlink en Arc $FEED"
else
  echo "Euro: índice 1000 de la pizarra Chainlink (lo publica el alimentador desde la v0.4)"
fi
RED=()
if "$FORGE" script --help 2>/dev/null | grep -q -- '--network'; then RED=(--network arc); fi

"$FORGE" build >/dev/null
"$FORGE" test --match-path contracts/test/V04.t.sol >/tmp/harc-v04-pruebas.txt 2>&1 || { cat /tmp/harc-v04-pruebas.txt; echo "✗ Fallan las pruebas de la v0.4: no sigo."; exit 1; }
echo "✓ Pruebas de la v0.4: $(sed 's/\x1b\[[0-9;]*m//g' /tmp/harc-v04-pruebas.txt | grep -oE '[0-9]+ tests? passed' | tail -1)"
if [ "${1:-}" = "--enviar" ]; then
  [ ! -e deployments/arc-testnet-v04.json ] || { echo "Ya hay deployments/arc-testnet-v04.json: la v0.4 ya está desplegada."; exit 1; }
  export ARC_SALIDA=deployments/arc-testnet-v04.json
  "$FORGE" script contracts/script/V04Arc.s.sol:V04Arc --rpc-url "$RPC" "${RED[@]}" --broadcast --slow
  echo
  echo "✓ v0.4 desplegada: deployments/arc-testnet-v04.json"
  echo "  Siguiente: node scripts/alimentador-fuentes.mjs (añade EUR/USD) y reinicia el alimentador."
else
  export ARC_SALIDA=deployments/arc-testnet-v04.simulacion.json
  "$FORGE" script contracts/script/V04Arc.s.sol:V04Arc --rpc-url "$RPC" "${RED[@]}"
  echo
  echo "Solo simulado. Si está bien: bash scripts/desplegar-v04.sh --enviar"
fi
