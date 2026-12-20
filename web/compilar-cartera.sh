#!/usr/bin/env bash
# harc-web: compila sitio/cartera.js (WalletConnect) DENTRO de la caja de harc, no como root: copia cartera-src a
# /home/harc/harc-web-cartera, instala las dependencias exactas del package-lock.json (con su integridad, sin ejecutar
# scripts de instalación) y compila con esbuild. Después copia el resultado a sitio/.
#   sudo bash compilar-cartera.sh
set -euo pipefail

DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
DESTINO=/home/harc/harc-web-cartera

fallo() { echo "ERROR: $*" >&2; exit 1; }
[ "$(id -u)" -eq 0 ] || fallo "ejecútalo como root (sudo bash compilar-cartera.sh)"
id harc >/dev/null 2>&1 || fallo "no existe el usuario harc (harc-infra)"
command -v harc-shell >/dev/null || fallo "no encuentro harc-shell (harc-infra)"
for f in package.json package-lock.json cartera.js; do [ -f "$DIR/cartera-src/$f" ] || fallo "falta cartera-src/$f"; done

echo "== 1/3 Copiar cartera-src a $DESTINO"
rm -rf "$DESTINO"
install -d -o harc -g harc -m 700 "$DESTINO"
install -o harc -g harc -m 644 "$DIR/cartera-src/package.json" "$DIR/cartera-src/package-lock.json" "$DIR/cartera-src/cartera.js" "$DESTINO/"

echo "== 2/3 Instalar y compilar como harc (en su caja)"
harc-shell "cd ~/harc-web-cartera && npm ci --ignore-scripts --no-audit --no-fund && npm run compilar"

echo "== 3/3 Copiar el resultado a sitio/"
[ -s "$DESTINO/dist/cartera.js" ] || fallo "la compilación no ha dejado dist/cartera.js"
[ -f "$DESTINO/dist/cartera.js.LEGAL.txt" ] || fallo "la compilación no ha dejado dist/cartera.js.LEGAL.txt"
TAM="$(stat -c %s "$DESTINO/dist/cartera.js")"
[ "$TAM" -gt 200000 ] && [ "$TAM" -lt 8000000 ] || fallo "cartera.js tiene un tamaño raro ($TAM bytes)"
grep -q 'eth_sendTransaction' "$DESTINO/dist/cartera.js" || fallo "cartera.js no parece el módulo de WalletConnect"
install -m 644 "$DESTINO/dist/cartera.js" "$DIR/sitio/cartera.js"
install -m 644 "$DESTINO/dist/cartera.js.LEGAL.txt" "$DIR/sitio/cartera.js.LEGAL.txt"
echo "OK: sitio/cartera.js ($((TAM / 1024)) KB) · sha256 $(sha256sum "$DIR/sitio/cartera.js" | cut -c1-16)…"
echo "Siguiente: python3 $DIR/generar-config.py /home/harc/h10x-lend-arc/deployments/arc-testnet.json && bash $DIR/instalar.sh"
