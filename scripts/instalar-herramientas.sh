#!/usr/bin/env bash
# Node y Foundry solo para este usuario (la primera vez), dentro de la caja de harc. No toca el sistema ni las
# herramientas de los otros proyectos.
#   bash scripts/instalar-herramientas.sh
set -euo pipefail
cd "$(dirname "$0")/.."
if [ "$(id -u)" -eq 0 ]; then echo "No lo ejecutes como root: entra con harc-shell."; exit 1; fi

echo "== Node (en ~/.local/node)"
bash scripts/instalar-node.sh

echo "== Foundry (en ~/.foundry), con su instalador oficial"
if [ ! -x "$HOME/.foundry/bin/foundryup" ]; then
  curl -fsSL https://foundry.paradigm.xyz | bash
fi
"$HOME/.foundry/bin/foundryup"

echo
echo "Herramientas listas. Para esta consola: source ~/.profile"
echo "Siguiente: bash scripts/preparar.sh"
