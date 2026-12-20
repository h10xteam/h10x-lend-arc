#!/usr/bin/env bash
# Prepara h10x-lend-arc: forge-std fijado, compilación, huellas y pruebas. No toca nada fuera de esta carpeta, salvo
# la caché de Foundry. En el VPS, como el usuario del proyecto (nunca como root).
set -euo pipefail
cd "$(dirname "$0")/.."

FORGE_STD_TAG="v1.15.0"
FORGE_STD_COMMIT="0844d7e1fc5e60d77b68e469bff60265f236c398"

echo "== 1/5 Comprobaciones"
if [ "$(id -u)" -eq 0 ]; then
  echo "No lo ejecutes como root."
  exit 1
fi
if [ -x "$HOME/.local/node/bin/node" ]; then export PATH="$HOME/.local/node/bin:$PATH"; fi
command -v node >/dev/null || { echo "Falta Node (20.12 o más)."; exit 1; }
command -v git >/dev/null || { echo "Falta git."; exit 1; }
if ! command -v forge >/dev/null; then
  if [ -x "$HOME/.foundry/bin/forge" ]; then
    export PATH="$HOME/.foundry/bin:$PATH"
  else
    echo "Falta Foundry para este usuario: curl -L https://foundry.paradigm.xyz | bash && ~/.foundry/bin/foundryup"
    exit 1
  fi
fi
echo "usuario $(id -un) · node $(node -v) · $(forge --version | head -1)"

echo "== 2/5 forge-std $FORGE_STD_TAG (fijado)"
if [ ! -d lib/forge-std ]; then
  git -c advice.detachedHead=false clone --quiet --depth 1 --branch "$FORGE_STD_TAG" https://github.com/foundry-rs/forge-std lib/forge-std
fi
REV="$(git -C lib/forge-std rev-parse HEAD)"
if [ "$REV" != "$FORGE_STD_COMMIT" ]; then
  echo "forge-std no está en el commit esperado ($REV). Borra lib/forge-std y repite."
  exit 1
fi

echo "== 3/5 Compilación (solc 0.8.19 para Morpho y el IRM, 0.8.27 para lo demás; la primera vez descarga solc)"
forge build

echo "== 4/5 Huellas"
node scripts/huellas.mjs

echo "== 5/5 Pruebas de los contratos"
forge test

echo
echo "Listo. La campaña larga de seguridad: bash scripts/seguridad.sh"
