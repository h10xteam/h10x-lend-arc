#!/usr/bin/env bash
# harc-web: publica la web de H10X Lend en Arc (testnet) en lendingarc.h10xindex.xyz con el Caddy del VPS.
# v0.1: la web de Hedera (hlend-web v0.7) llevada a Arc: lee el RPC público de Arc testnet, wallet del navegador
#       (EIP-1193/EIP-6963) en vez de WalletConnect de Hedera, USDC de Arc (grifo de Circle) y config.js generado con
#       generar-config.py desde deployments/arc-testnet.json.
# v0.2: WalletConnect para conectar desde Safari o Chrome del móvil la app de la wallet (MetaMask…) sin salir de la
#       página (cartera.js, compilado con compilar-cartera.sh dentro de la caja de harc) y aviso de la operación fijo
#       abajo.
# v0.3: los saldos que el RPC no devuelve en un lote se repiten una a una y, si aun así fallan, se quedan con el último
#       leído; el enlace para abrir la wallet, en otra pestaña.
# Solo crea /srv/harc-web y /etc/caddy/sites/lendingarc.caddy. No toca el Caddyfile, ni otros sitios (lend.h10xindex.xyz
# incluido), ni nada de h10x. Si la validación de Caddy falla, deja todo como estaba.
set -euo pipefail

DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
WEB=/srv/harc-web
SITIO=/etc/caddy/sites/lendingarc.caddy
CADDYFILE=/etc/caddy/Caddyfile
DOMINIO=lendingarc.h10xindex.xyz
RPC=https://rpc.testnet.arc.io
TS="$(date +%Y%m%d-%H%M%S)"
COPIAS=/root/harc-web-copias/$TS

fallo() { echo "ERROR: $*" >&2; exit 1; }
paso() { echo "== $*"; }

[ "$(id -u)" -eq 0 ] || fallo "ejecútalo como root (sudo bash instalar.sh)"
command -v caddy >/dev/null || fallo "no encuentro caddy"
[ -f "$CADDYFILE" ] || fallo "no existe $CADDYFILE"
[ -d /etc/caddy/sites ] || fallo "no existe /etc/caddy/sites"
grep -q '^import /etc/caddy/sites/\*\.caddy' "$CADDYFILE" || fallo "el Caddyfile no importa /etc/caddy/sites/*.caddy"
if [ ! -f "$DIR/sitio/config.js" ] || ! head -n 1 "$DIR/sitio/config.js" | grep -q 'Generado por generar-config.py'; then
  fallo "falta sitio/config.js generado. Antes: python3 $DIR/generar-config.py /home/harc/h10x-lend-arc/deployments/arc-testnet.json"
fi
if [ ! -s "$DIR/sitio/cartera.js" ] || [ ! -f "$DIR/sitio/cartera.js.LEGAL.txt" ]; then
  fallo "falta sitio/cartera.js (WalletConnect). Antes: bash $DIR/compilar-cartera.sh"
fi
if [ ! -s "$DIR/sitio/passkey.js" ]; then
  fallo "falta sitio/passkey.js (cuenta con passkey, v0.4). Antes: bash $DIR/compilar-passkey.sh"
fi
FICHEROS="index.html estilos.css app.js config.js cartera.js cartera.js.LEGAL.txt passkey.js passkey.js.LEGAL.txt favicon.svg fuentes/archivo-latin-wdth-normal.woff2 fuentes/inter-tight-latin-wght-normal.woff2 fuentes/inter-tight-latin-wght-italic.woff2 fuentes/LICENCIAS.txt"
for f in $FICHEROS; do
  [ -f "$DIR/sitio/$f" ] || fallo "falta sitio/$f en el paquete"
done
[ -f "$DIR/lendingarc.caddy" ] || fallo "falta lendingarc.caddy en el paquete"
if [ -f "$SITIO" ] || [ -d "$WEB" ]; then echo "(ya estaba instalada: la sustituyo y guardo copia de lo anterior)"; fi
if grep -rqs "^$DOMINIO\b" /etc/caddy/sites --include='*.caddy' --exclude="$(basename "$SITIO")"; then
  fallo "otro sitio de /etc/caddy/sites ya sirve $DOMINIO"
fi

paso "1/6 Caddy actual válido"
caddy validate --config "$CADDYFILE" --adapter caddyfile >/dev/null 2>&1 \
  || fallo "la configuración actual de Caddy ya no valida; no sigo para no empeorarla"
echo "OK"

paso "2/6 Ficheros de la web en $WEB"
install -d -m 700 "$COPIAS"
rm -rf "$WEB.nueva"
install -d -o root -g root -m 755 "$WEB.nueva" "$WEB.nueva/fuentes"
for f in $FICHEROS; do
  install -o root -g root -m 644 "$DIR/sitio/$f" "$WEB.nueva/$f"
done
if [ -d "$DIR/sitio/iconos" ]; then
  install -d -o root -g root -m 755 "$WEB.nueva/iconos"
  for f in "$DIR"/sitio/iconos/*; do
    [ -f "$f" ] && [ ! -L "$f" ] || continue
    n="$(basename "$f")"
    if printf '%s' "$n" | grep -Eq '^[A-Z]{2,6}\.(png|webp)$' && [ "$(stat -c %s "$f")" -le 300000 ]; then
      install -o root -g root -m 644 "$f" "$WEB.nueva/iconos/$n"
    else
      echo "  (icono ignorado: $n)"
    fi
  done
fi
if [ -d "$WEB" ]; then
  cp -a "$WEB" "$COPIAS/harc-web"
  rm -rf "$WEB.anterior"
  mv "$WEB" "$WEB.anterior"
fi
mv "$WEB.nueva" "$WEB"
echo "OK ($(find "$WEB" -type f | wc -l) ficheros)"

paso "3/6 Sitio de Caddy en $SITIO"
if [ -f "$SITIO" ]; then cp -a "$SITIO" "$COPIAS/lendingarc.caddy"; fi
install -o root -g root -m 644 "$DIR/lendingarc.caddy" "$SITIO.nuevo"
mv "$SITIO.nuevo" "$SITIO"
echo "OK"

paso "4/6 Validar la configuración completa"
if ! caddy validate --config "$CADDYFILE" --adapter caddyfile >/dev/null 2>"$COPIAS/validar.log"; then
  echo "La validación ha fallado; restauro lo anterior." >&2
  if [ -f "$COPIAS/lendingarc.caddy" ]; then cp -a "$COPIAS/lendingarc.caddy" "$SITIO"; else rm -f "$SITIO"; fi
  rm -rf "$WEB"
  if [ -d "$WEB.anterior" ]; then mv "$WEB.anterior" "$WEB"; fi
  tail -n 5 "$COPIAS/validar.log" >&2
  fallo "no se ha recargado Caddy; todo sigue como antes"
fi
echo "OK"

paso "5/6 Recargar Caddy"
systemctl reload caddy
sleep 2
systemctl is-active --quiet caddy || fallo "caddy no está activo tras recargar: revisa 'journalctl -u caddy -n 30'"
echo "OK"

paso "6/6 Comprobaciones"
IP_DNS="$(getent ahostsv4 "$DOMINIO" 2>/dev/null | awk 'NR==1{print $1}' || true)"
IP_LEND="$(getent ahostsv4 lend.h10xindex.xyz 2>/dev/null | awk 'NR==1{print $1}' || true)"
echo "DNS $DOMINIO -> ${IP_DNS:-sin resolver todavía} (lend.h10xindex.xyz -> ${IP_LEND:-?})"
if [ -n "$IP_DNS" ]; then
  CODIGO="$(curl -s -o /dev/null -w '%{http_code}' --max-time 20 "https://$DOMINIO/" || true)"
  echo "HTTPS $DOMINIO -> ${CODIGO:-sin respuesta} (200 = publicada; si falla, Caddy pedirá el certificado en el siguiente intento)"
else
  echo "Crea en GoDaddy el registro A 'lendingarc' con la misma IP que 'lend'${IP_LEND:+ ($IP_LEND)}. Caddy pedirá el certificado solo cuando resuelva."
fi
# El navegador lee el RPC de Arc desde la web: hace falta que acepte peticiones de otro origen (CORS).
CORS="$(curl -s -o /dev/null -D - --max-time 15 -X OPTIONS \
  -H "Origin: https://$DOMINIO" -H 'Access-Control-Request-Method: POST' -H 'Access-Control-Request-Headers: content-type' \
  "$RPC" | grep -ci '^access-control-allow-origin' || true)"
LOTE="$(curl -s --max-time 15 -H 'content-type: application/json' -H "Origin: https://$DOMINIO" \
  -d '[{"jsonrpc":"2.0","id":1,"method":"eth_chainId","params":[]},{"jsonrpc":"2.0","id":2,"method":"eth_blockNumber","params":[]}]' "$RPC" || true)"
if [ "${CORS:-0}" -ge 1 ]; then echo "RPC de Arc testnet: acepta peticiones desde la web (CORS OK)"; else echo "AVISO: el RPC de Arc no ha confirmado CORS; pásame este aviso"; fi
case "$LOTE" in
  \[*0x4cef52*) echo "RPC de Arc testnet: acepta lotes (los saldos van en una sola petición)" ;;
  *) echo "RPC de Arc testnet: no acepta lotes; la web pedirá los saldos uno a uno (funciona igual)" ;;
esac
SODAX_CORS="$(curl -s -o /dev/null -D - --max-time 15 -H "Origin: https://$DOMINIO" \
  https://api.sodax.com/v1/be/oracle/markets | grep -i '^access-control-allow-origin' | tr -d '\r' || true)"
if [ -n "$SODAX_CORS" ]; then
  echo "SODAX: acepta peticiones desde la web ($SODAX_CORS): el precio orientativo con el mercado cerrado saldrá"
else
  echo "SODAX no deja leer su precio desde el navegador: el aviso de precio orientativo no saldrá (el resto funciona igual)"
fi
echo
echo "Listo. Copias en $COPIAS. Para deshacer: sudo bash $DIR/deshacer.sh"
