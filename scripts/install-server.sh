#!/usr/bin/env bash
# Sets up everything on a new Ubuntu or Debian server. Safe to run again: it keeps an existing .env and all data.
#   sudo bash scripts/install-server.sh [--email owner@example.com] [--name "Full Name"] [--address 203.0.113.10]
#
# The system works straight away at https://<server address> with a temporary certificate, which browsers warn about.
# When the domain points at this server:   sudo bash scripts/set-domain.sh ruwa.org.zw
set -euo pipefail
cd "$(dirname "$0")/.."

email=""; name=""; address=""
while [ $# -gt 0 ]; do
  case "$1" in
    --email) email="$2"; shift 2 ;;
    --name) name="$2"; shift 2 ;;
    --address) address="$2"; shift 2 ;;
    *) echo "Unknown option: $1" >&2; exit 2 ;;
  esac
done
say() { printf '\n==> %s\n' "$*"; }
die() { printf '\n%s\n' "$*" >&2; exit 1; }

[ "$(id -u)" = 0 ] || die "Run this with sudo."
command -v apt-get >/dev/null || die "This script is for Ubuntu and Debian."
. /etc/os-release
case "$ID" in ubuntu|debian) ;; *) die "This script is for Ubuntu and Debian, not $ID." ;; esac
if [ -z "$address" ]; then
  address="$(ip -4 route get 1.1.1.1 2>/dev/null | sed -n 's/.* src \([0-9.]*\).*/\1/p')"
  case "$address" in 10.*|192.168.*|172.1[6-9].*|172.2[0-9].*|172.3[01].*|100.6[4-9].*|100.[7-9][0-9].*|100.1[01][0-9].*|100.12[0-7].*)
    die "This server only knows its private address $address. Run again with --address <public IP>, as shown by your hosting provider." ;;
  esac
fi
[[ "$address" =~ ^[0-9]+(\.[0-9]+){3}$ ]] || die "The server's address could not be found. Run again with --address <public IP>."
free_mb="$(df -Pm . | awk 'NR==2 {print $4}')"
[ "$free_mb" -ge 8000 ] || die "At least 8 GB of free disk space is needed; there is ${free_mb} MB."

if [ ! -f .env ]; then
  while [[ ! "$email" =~ ^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+$ ]]; do read -rp "E-mail address of the system owner: " email </dev/tty; done
  if [ -z "$name" ]; then read -rp "Full name of the system owner: " name </dev/tty; fi
  name="$(printf '%s' "${name:-System Administrator}" | tr -d '"\\$`\r\n')"
fi

say "System packages and security updates"
export DEBIAN_FRONTEND=noninteractive
apt-get update -qq
apt-get install -y -qq ca-certificates curl git openssl nginx certbot cron fail2ban unattended-upgrades >/dev/null
printf 'APT::Periodic::Update-Package-Lists "1";\nAPT::Periodic::Unattended-Upgrade "1";\n' > /etc/apt/apt.conf.d/20auto-upgrades
systemctl enable --now fail2ban cron nginx >/dev/null 2>&1 || true

if ! docker compose version >/dev/null 2>&1; then
  say "Docker, from Docker's own package source"
  install -m 0755 -d /etc/apt/keyrings
  curl -fsSL "https://download.docker.com/linux/$ID/gpg" -o /etc/apt/keyrings/docker.asc
  chmod a+r /etc/apt/keyrings/docker.asc
  echo "deb [arch=$(dpkg --print-architecture) signed-by=/etc/apt/keyrings/docker.asc] https://download.docker.com/linux/$ID $VERSION_CODENAME stable" > /etc/apt/sources.list.d/docker.list
  apt-get update -qq
  apt-get install -y -qq docker-ce docker-ce-cli containerd.io docker-buildx-plugin docker-compose-plugin >/dev/null
fi
systemctl enable --now docker >/dev/null 2>&1 || true

mem_mb="$(awk '/MemTotal/ {print int($2/1024)}' /proc/meminfo)"
if [ "$mem_mb" -lt 3800 ] && [ "$(swapon --show --noheadings | wc -l)" -eq 0 ]; then
  say "Swap file: building needs more memory than the ${mem_mb} MB here"
  fallocate -l 3G /swapfile && chmod 600 /swapfile && mkswap /swapfile >/dev/null && swapon /swapfile
  grep -q '^/swapfile ' /etc/fstab || echo '/swapfile none swap sw 0 0' >> /etc/fstab
fi

if [ ! -f .env ]; then
  say "Settings file with new random secrets"
  umask 077
  sed -e "s|^DB_PASSWORD=.*|DB_PASSWORD=$(openssl rand -hex 24)|" \
      -e "s|^DB_ROOT_PASSWORD=.*|DB_ROOT_PASSWORD=$(openssl rand -hex 24)|" \
      -e "s|^AUTH_SECRET=.*|AUTH_SECRET=$(openssl rand -hex 48)|" \
      -e "s|^CRON_SECRET=.*|CRON_SECRET=$(openssl rand -hex 32)|" \
      -e "s|^WHATSAPP_VERIFY_TOKEN=.*|WHATSAPP_VERIFY_TOKEN=$(openssl rand -hex 24)|" \
      -e "s|^APP_URL=.*|APP_URL=https://$address|" \
      .env.docker.example | grep -v -e '^ADMIN_EMAIL=' -e '^ADMIN_NAME=' > .env
  printf 'ADMIN_EMAIL=%s\nADMIN_NAME="%s"\n' "$email" "$name" >> .env
  umask 022
fi
chmod 600 .env

if [ ! -f /etc/nginx/sites-available/ruwa.conf ]; then
  say "nginx, with a temporary certificate for $address"
  mkdir -p /etc/ssl/ruwa
  if [ ! -f /etc/ssl/ruwa/temporary.key ]; then
    openssl req -x509 -newkey rsa:2048 -nodes -days 825 -subj "/CN=$address" -addext "subjectAltName=IP:$address" \
      -keyout /etc/ssl/ruwa/temporary.key -out /etc/ssl/ruwa/temporary.crt 2>/dev/null
    chmod 600 /etc/ssl/ruwa/temporary.key
  fi
  if [ -L /etc/nginx/sites-enabled/default ]; then rm /etc/nginx/sites-enabled/default; fi
  bash scripts/nginx-site.sh "$address" "$address" /etc/ssl/ruwa/temporary.crt /etc/ssl/ruwa/temporary.key
fi

say "Building and starting the system (the first time takes several minutes)"
bash scripts/deploy-docker.sh --pulled

url="$(sed -n 's/^APP_URL=//p' .env | tail -1)"
cat <<TXT

------------------------------------------------------------------------
The system is running.

  Address         $url
  Sign in with    $(sed -n 's/^ADMIN_EMAIL=//p' .env | tail -1)
  First password  printed above, after "First password"; it is not stored

  Ports 80 and 443 must be open in your hosting provider's firewall.
  The certificate is temporary, so the browser shows a warning for now.
  When the domain points to $address:

      sudo bash $PWD/scripts/set-domain.sh ruwa.org.zw

  Then sign in, set up two-factor, and open Settings, Backups & restore.
------------------------------------------------------------------------
TXT
