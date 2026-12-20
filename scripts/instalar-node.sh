#!/usr/bin/env bash
# Instala Node 22 (LTS) solo para este usuario, en ~/.local/node, sin tocar el Node del sistema ni el de los otros
# proyectos de la caja. Descarga el paquete oficial de nodejs.org y comprueba su SHA-256 antes de instalarlo.
#   bash scripts/instalar-node.sh
set -euo pipefail
if [ "$(id -u)" -eq 0 ]; then echo "No lo ejecutes como root: entra con harc-shell."; exit 1; fi
LINEA="${NODE_LINEA:-latest-v22.x}"
BASE="https://nodejs.org/dist/$LINEA"
case "$(uname -m)" in
  x86_64) ARQ=linux-x64 ;;
  aarch64) ARQ=linux-arm64 ;;
  *) echo "Arquitectura no prevista: $(uname -m)"; exit 1 ;;
esac
for orden in curl tar sha256sum xz; do command -v "$orden" >/dev/null || { echo "Falta $orden."; exit 1; }; done

TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT
curl -fsSL "$BASE/SHASUMS256.txt" -o "$TMP/SHASUMS256.txt"
FICHERO="$(grep -oE "node-v[0-9]+\.[0-9]+\.[0-9]+-$ARQ\.tar\.xz" "$TMP/SHASUMS256.txt" | head -1)"
[ -n "$FICHERO" ] || { echo "No encuentro el paquete de $ARQ en $BASE"; exit 1; }
echo "Descargando $FICHERO…"
curl -fsSL "$BASE/$FICHERO" -o "$TMP/$FICHERO"
( cd "$TMP" && grep " $FICHERO\$" SHASUMS256.txt | sha256sum -c - )

DESTINO="$HOME/.local/${FICHERO%.tar.xz}"
mkdir -p "$HOME/.local"
if [ ! -d "$DESTINO" ]; then tar -xJf "$TMP/$FICHERO" -C "$HOME/.local"; fi
ln -sfn "$DESTINO" "$HOME/.local/node"
LINEA_PATH='export PATH="$HOME/.local/node/bin:$PATH"'
touch "$HOME/.profile"
grep -qxF "$LINEA_PATH" "$HOME/.profile" || echo "$LINEA_PATH" >> "$HOME/.profile"
echo "Node instalado: $("$HOME/.local/node/bin/node" -v) en $DESTINO"
echo "Para esta consola: source ~/.profile"
