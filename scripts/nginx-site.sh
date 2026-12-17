#!/usr/bin/env bash
# Writes the nginx site from the template and reloads nginx; puts the old site back when the new one is not accepted.
#   nginx-site.sh <name> "<all names>" <certificate> <key>
set -euo pipefail
cd "$(dirname "$0")/.."
name="$1"; names="$2"; cert="$3"; key="$4"
site=/etc/nginx/sites-available/ruwa.conf
old="$(mktemp)"; had=0
if [ -f "$site" ]; then cp "$site" "$old"; had=1; fi
mkdir -p /var/www/certbot
sed -e "s|__NAMES__|$names|g" -e "s|__NAME__|$name|g" -e "s|__CERT__|$cert|g" -e "s|__KEY__|$key|g" deploy/nginx/site.conf.template > "$site"
ln -sf "$site" /etc/nginx/sites-enabled/ruwa.conf
if ! nginx -t 2>/tmp/ruwa-nginx.err; then
  cat /tmp/ruwa-nginx.err >&2
  if [ "$had" = 1 ]; then cp "$old" "$site"; else rm -f "$site" /etc/nginx/sites-enabled/ruwa.conf; fi
  rm -f "$old"
  echo "nginx did not accept the new site; the previous one is back in place." >&2
  exit 1
fi
rm -f "$old"
systemctl reload nginx 2>/dev/null || systemctl restart nginx
