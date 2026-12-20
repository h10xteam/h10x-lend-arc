#!/usr/bin/env bash
# harc-web: retira la web de H10X Lend en Arc. Mueve (no borra) el sitio de Caddy y los ficheros a /root/harc-web-retirado/.
# No toca lend.h10xindex.xyz ni ningún otro sitio.
set -euo pipefail

WEB=/srv/harc-web
SITIO=/etc/caddy/sites/lendingarc.caddy
CADDYFILE=/etc/caddy/Caddyfile
DESTINO=/root/harc-web-retirado/$(date +%Y%m%d-%H%M%S)

fallo() { echo "ERROR: $*" >&2; exit 1; }

[ "$(id -u)" -eq 0 ] || fallo "ejecútalo como root (sudo bash deshacer.sh)"
install -d -m 700 "$DESTINO"

if [ -f "$SITIO" ]; then mv "$SITIO" "$DESTINO/lendingarc.caddy"; echo "Sitio de Caddy movido"; fi
caddy validate --config "$CADDYFILE" --adapter caddyfile >/dev/null 2>&1 || {
  if [ -f "$DESTINO/lendingarc.caddy" ]; then mv "$DESTINO/lendingarc.caddy" "$SITIO"; fi
  fallo "la configuración no valida sin lendingarc.caddy; lo he devuelto a su sitio y no recargo"
}
systemctl reload caddy
echo "Caddy recargado"

for d in "$WEB" "$WEB.anterior"; do
  if [ -d "$d" ]; then mv "$d" "$DESTINO/$(basename "$d")"; fi
done
echo "Retirado. Todo está en $DESTINO"
