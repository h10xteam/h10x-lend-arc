#!/usr/bin/env bash
# Alimentador de precios de H10X Lend en Arc testnet. Lo lanza harc-alimentador.service como harc, dentro de su caja.
# A mano, desde harc-shell: node scripts/alimentador.mjs --simular
set -uo pipefail
cd "$(dirname "$0")/.." || exit 1
if [ -x "$HOME/.local/node/bin/node" ]; then export PATH="$HOME/.local/node/bin:$PATH"; fi
# Un solo proceso, para que la señal de parada de systemd le llegue directamente.
exec node scripts/alimentador.mjs
