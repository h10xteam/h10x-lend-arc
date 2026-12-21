#!/usr/bin/env bash
# Keeper de liquidaciones de H10X Lend en Arc testnet (v0.6). Lo lanza harc-keeper.service como harc, dentro de su caja.
# A mano, desde harc-shell: node scripts/keeper.mjs --simular
set -uo pipefail
cd "$(dirname "$0")/.." || exit 1
if [ -x "$HOME/.local/node/bin/node" ]; then export PATH="$HOME/.local/node/bin:$PATH"; fi
exec node scripts/keeper.mjs
