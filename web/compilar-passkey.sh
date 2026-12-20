#!/usr/bin/env bash
# harc-web v0.4: compila sitio/passkey.js (cuenta con passkey de Circle Modular Wallets) DENTRO de la caja de harc,
# no como root, igual que compilar-cartera.sh. Como aún no hay package-lock.json, la primera vez npm lo resuelve
# (sin ejecutar scripts de instalación) y lo deja en passkey-src/package-lock.json para fijarlo en la siguiente versión.
#   sudo bash compilar-passkey.sh
set -euo pipefail

DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
DESTINO=/home/harc/harc-web-passkey

fallo() { echo "ERROR: $*" >&2; exit 1; }
[ "$(id -u)" -eq 0 ] || fallo "ejecútalo como root (sudo bash compilar-passkey.sh)"
id harc >/dev/null 2>&1 || fallo "no existe el usuario harc (harc-infra)"
command -v harc-shell >/dev/null || fallo "no encuentro harc-shell (harc-infra)"
for f in package.json passkey.js; do [ -f "$DIR/passkey-src/$f" ] || fallo "falta passkey-src/$f"; done

echo "== 1/3 Copiar passkey-src a $DESTINO"
rm -rf "$DESTINO"
install -d -o harc -g harc -m 700 "$DESTINO"
install -o harc -g harc -m 644 "$DIR/passkey-src/package.json" "$DIR/passkey-src/passkey.js" "$DESTINO/"
if [ -f "$DIR/passkey-src/package-lock.json" ]; then
  install -o harc -g harc -m 644 "$DIR/passkey-src/package-lock.json" "$DESTINO/"
  INSTALAR="npm ci --ignore-scripts --no-audit --no-fund"
else
  INSTALAR="npm install --ignore-scripts --no-audit --no-fund"
fi

echo "== 2/3 Instalar y compilar como harc (en su caja)"
harc-shell "cd ~/harc-web-passkey && $INSTALAR && npm ls --depth=0 && npm run compilar"

echo "== 3/3 Copiar el resultado a sitio/"
[ -s "$DESTINO/dist/passkey.js" ] || fallo "la compilación no ha dejado dist/passkey.js"
TAM="$(stat -c %s "$DESTINO/dist/passkey.js")"
[ "$TAM" -gt 50000 ] && [ "$TAM" -lt 8000000 ] || fallo "passkey.js tiene un tamaño raro ($TAM bytes)"
grep -q 'arcTestnet' "$DESTINO/dist/passkey.js" || fallo "passkey.js no parece el módulo de passkey"
install -m 644 "$DESTINO/dist/passkey.js" "$DIR/sitio/passkey.js"
if [ -f "$DESTINO/dist/passkey.js.LEGAL.txt" ]; then install -m 644 "$DESTINO/dist/passkey.js.LEGAL.txt" "$DIR/sitio/passkey.js.LEGAL.txt"; else : > "$DIR/sitio/passkey.js.LEGAL.txt"; fi
[ -f "$DIR/passkey-src/package-lock.json" ] || install -m 644 "$DESTINO/package-lock.json" "$DIR/passkey-src/package-lock.json"
echo "OK: sitio/passkey.js ($((TAM / 1024)) KB) · sha256 $(sha256sum "$DIR/sitio/passkey.js" | cut -c1-16)… · lock $(sha256sum "$DIR/passkey-src/package-lock.json" | cut -c1-16)…"
