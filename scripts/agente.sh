#!/usr/bin/env bash
# Agente protector de H10X Lend en Arc testnet (v0.4). Lo lanza harc-agente.service como harc, dentro de su caja.
# A mano, desde harc-shell: node scripts/agente-protector.mjs --simular
set -uo pipefail
cd "$(dirname "$0")/.." || exit 1
if [ -x "$HOME/.local/node/bin/node" ]; then export PATH="$HOME/.local/node/bin:$PATH"; fi
exec node scripts/agente-protector.mjs
