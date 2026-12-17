#!/usr/bin/env bash
# Moves the system to a domain with a real certificate. Run it when the domain's A record points at this server.
#   sudo bash scripts/set-domain.sh ruwa.org.zw
#   --email <address>   for Let's Encrypt's expiry notices (default: ADMIN_EMAIL from .env)
#   --force             skip the check that the domain points here, e.g. behind Cloudflare
# By running it you accept the Let's Encrypt terms of service (https://letsencrypt.org/repository/).
set -euo pipefail
cd "$(dirname "$0")/.."

domain=""; email=""; force=0
while [ $# -gt 0 ]; do
  case "$1" in
    --email) email="$2"; shift 2 ;;
    --force) force=1; shift ;;
    -*) echo "Unknown option: $1" >&2; exit 2 ;;
    *) domain="$(printf '%s' "$1" | tr 'A-Z' 'a-z')"; shift ;;
  esac
done
die() { printf '%s\n' "$*" >&2; exit 1; }
[ "$(id -u)" = 0 ] || die "Run this with sudo."
[[ "$domain" =~ ^([a-z0-9]([a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,}$ ]] || die "Give the domain, for example: sudo bash scripts/set-domain.sh ruwa.org.zw"
[ -f .env ] && [ -f /etc/nginx/sites-available/ruwa.conf ] || die "Run scripts/install-server.sh first."
[ -n "$email" ] || email="$(sed -n 's/^ADMIN_EMAIL=//p' .env | tail -1)"

mine="$(hostname -I) $(ip -4 route get 1.1.1.1 2>/dev/null | sed -n 's/.* src \([0-9.]*\).*/\1/p') $(sed -n 's|^APP_URL=https://\([0-9.]*\)$|\1|p' .env)"
points_here() { local a; for a in $(getent ahostsv4 "$1" 2>/dev/null | awk '{print $1}' | sort -u); do case " $mine " in *" $a "*) return 0 ;; esac; done; return 1; }
if [ "$force" = 0 ] && ! points_here "$domain"; then
  die "$domain does not point at this server yet (it gives: $(getent ahostsv4 "$domain" | awk '{print $1}' | sort -u | tr '\n' ' ')).
At the domain provider, add an A record for $domain with the value $(ip -4 route get 1.1.1.1 | sed -n 's/.* src \([0-9.]*\).*/\1/p').
New records can take up to a day. Nothing was changed; run this again later."
fi
names="$domain"; args=(-d "$domain")
if points_here "www.$domain"; then names="$domain www.$domain"; args+=(-d "www.$domain"); fi

site=/etc/nginx/sites-available/ruwa.conf
before="$(mktemp)"; cp "$site" "$before"
undo() { cp "$before" "$site"; nginx -t 2>/dev/null && systemctl reload nginx; rm -f "$before"; die "$1 The system still works at its earlier address."; }
cert="$(sed -n 's/^ *ssl_certificate  *\(.*\);/\1/p' "$site")"; key="$(sed -n 's/^ *ssl_certificate_key  *\(.*\);/\1/p' "$site")"

echo "==> Certificate for $names"
bash scripts/nginx-site.sh "$domain" "$names" "$cert" "$key" || undo "nginx could not be prepared."
certbot certonly --webroot -w /var/www/certbot "${args[@]}" --cert-name "$domain" --expand --non-interactive --agree-tos -m "$email" \
  --deploy-hook "systemctl reload nginx" || undo "The certificate was refused. Check that port 80 is open in the hosting provider's firewall."
bash scripts/nginx-site.sh "$domain" "$names" "/etc/letsencrypt/live/$domain/fullchain.pem" "/etc/letsencrypt/live/$domain/privkey.pem" || undo "nginx did not accept the certificate."
rm -f "$before"

echo "==> Telling the app its new address (the database is not restarted)"
sed -i "s|^APP_URL=.*|APP_URL=https://$domain|" .env
docker compose up -d --no-deps --wait --wait-timeout 180 app

if curl -fsS -m 20 -o /dev/null "https://$domain/api/public/branding"; then
  echo "==> Done: https://$domain   The certificate renews by itself."
else
  echo "The app runs, but https://$domain did not answer from this server. Check that port 443 is open in the hosting provider's firewall."
fi
