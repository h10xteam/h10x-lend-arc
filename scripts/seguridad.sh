#!/usr/bin/env bash
# Campaña de seguridad de los contratos (docs/hedera/SEGURIDAD.md y docs/ARC.md):
#   bash scripts/seguridad.sh            → pruebas de ataque, hallazgos, invariantes y fuzzing a fondo, y huellas
#   bash scripts/seguridad.sh --rapida   → lo mismo con menos vueltas
# La revisión en vivo de la plataforma de testnet llegará con los scripts de Arc (v0.2).
set -euo pipefail
cd "$(dirname "$0")/.."
if [ -x "$HOME/.local/node/bin/node" ]; then export PATH="$HOME/.local/node/bin:$PATH"; fi
if ! command -v forge >/dev/null && [ -x "$HOME/.foundry/bin/forge" ]; then export PATH="$HOME/.foundry/bin:$PATH"; fi

if [ "${1:-}" = "--rapida" ]; then
  export FOUNDRY_INVARIANT_RUNS=64 FOUNDRY_INVARIANT_DEPTH=100 FOUNDRY_FUZZ_RUNS=1000
else
  export FOUNDRY_INVARIANT_RUNS=1000 FOUNDRY_INVARIANT_DEPTH=200 FOUNDRY_FUZZ_RUNS=20000
fi
rm -rf cache/invariant # sin repetir fallos guardados de otras pasadas

echo "== 1/3 Contratos: ataques, hallazgos, Arc, invariantes (${FOUNDRY_INVARIANT_RUNS} × ${FOUNDRY_INVARIANT_DEPTH}) y fuzzing (${FOUNDRY_FUZZ_RUNS})"
inicio=$(date +%s)
estado=0
salida="$(forge test 2>&1)" || estado=$?
printf '%s\n' "$salida" | grep -E "^\[(PASS|FAIL)|^ invariant_|Ran [0-9]+ test suites|Failing tests" || true
if [ "$estado" -ne 0 ]; then
  echo "✗ Alguna prueba falla. Detalle:"
  printf '%s\n' "$salida" | grep -A12 "FAIL" | head -60
  exit 1
fi
echo "   ($(( $(date +%s) - inicio )) s)"

echo "== 2/3 Modo aislado (cada llamada, una transacción, como en la red)"
forge test --isolate >/dev/null && echo "   ✓ igual en modo aislado" || { echo "✗ falla en modo aislado: forge test --isolate"; exit 1; }

echo "== 3/3 Huellas"
node scripts/huellas.mjs | tail -1
