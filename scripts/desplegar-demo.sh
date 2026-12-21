#!/usr/bin/env bash
# v0.6: mercado de demostración (tDEMO con precio manual) para enseñar el keeper y las subastas holandesas en vivo.
#   harc-shell 'bash scripts/desplegar-demo.sh'           → simula (no envía nada)
#   harc-shell 'bash scripts/desplegar-demo.sh --enviar'  → lo envía y escribe deployments/arc-testnet-demo.json
# Crea tDEMO, su FuenteManual (solo la cuenta de despliegue fija el precio) y su oráculo con freno corto (2 min) y
# exclusiva de 3 min, el mercado en USDC con LLTV 62,5 %, su pre-liquidación, 7 USDC de liquidez y una posición de
# ejemplo (1 tDEMO a 10 $ y 5,6 USDC de deuda). Opcional en .env: ARC_DEMO_LIQUIDEZ (en unidades de 6 decimales).
# Necesita unos 9 USDC en la cuenta de despliegue (7 de liquidez y el gas).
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
LIQ="$(grep -m1 '^ARC_DEMO_LIQUIDEZ=' .env | cut -d= -f2- || true)"
if [ -n "$LIQ" ]; then
  [[ "$LIQ" =~ ^[0-9]+$ ]] || { echo "ARC_DEMO_LIQUIDEZ tiene que ser un número (6 decimales: 7000000 = 7 USDC)."; exit 1; }
  export ARC_DEMO_LIQUIDEZ="$LIQ"
fi
RED=()
if "$FORGE" script --help 2>/dev/null | grep -q -- '--network'; then RED=(--network arc); fi

"$FORGE" build >/dev/null
"$FORGE" test --match-path contracts/test/Demo.t.sol >/tmp/harc-demo-pruebas.txt 2>&1 || { cat /tmp/harc-demo-pruebas.txt; echo "✗ Fallan las pruebas de la demo: no sigo."; exit 1; }
echo "✓ Pruebas de la demo: $(sed 's/\x1b\[[0-9;]*m//g' /tmp/harc-demo-pruebas.txt | grep -oE '[0-9]+ tests? passed' | tail -1)"
if [ "${1:-}" = "--enviar" ]; then
  [ ! -e deployments/arc-testnet-demo.json ] || { echo "Ya hay deployments/arc-testnet-demo.json: la demo ya está desplegada."; exit 1; }
  export ARC_SALIDA=deployments/arc-testnet-demo.json
  "$FORGE" script contracts/script/DemoArc.s.sol:DemoArc --rpc-url "$RPC" "${RED[@]}" --broadcast --slow
  echo
  echo "✓ Demo desplegada: deployments/arc-testnet-demo.json"
  echo "  Siguiente: node scripts/verificar-contratos.mjs, node scripts/demo.mjs estado y el keeper (LEEME, v0.6)."
else
  export ARC_SALIDA=deployments/arc-testnet-demo.simulacion.json
  "$FORGE" script contracts/script/DemoArc.s.sol:DemoArc --rpc-url "$RPC" "${RED[@]}"
  echo
  echo "Solo simulado. Si está bien: bash scripts/desplegar-demo.sh --enviar"
fi
