#!/usr/bin/env bash
# Every release: pulls the latest code, rebuilds, restarts, waits until the app is healthy.
#   sudo bash scripts/deploy-docker.sh
set -euo pipefail
cd "$(dirname "$0")/.."

# Pull first, then start again from the version just pulled: bash reads a script as it runs, so carrying on in a file
# that git has just rewritten would execute a mix of old and new lines.
if [ "${1:-}" != "--pulled" ]; then
  echo "==> Pulling the latest code"
  git pull --ff-only
  exec bash "$0" --pulled
fi

[ -f .env ] || { echo "There is no .env yet. On a new server run scripts/install-server.sh."; exit 1; }
chmod 600 .env
value() { sed -n "s/^$1=//p" .env | tail -1 | sed -e 's/[[:space:]]*#.*$//' -e 's/^"//' -e 's/"$//'; }
for v in DB_PASSWORD DB_ROOT_PASSWORD AUTH_SECRET CRON_SECRET APP_URL ADMIN_EMAIL; do
  x="$(value "$v")"
  if [ -z "$x" ] || [[ "$x" == change-me* ]]; then echo "Set $v in .env first."; exit 1; fi
done
if [[ "$(value DB_PASSWORD)" =~ [^A-Za-z0-9_.-] ]]; then echo "DB_PASSWORD may only contain letters, digits and . _ - because it is part of the database URL."; exit 1; fi

echo "==> Building"
# the seed service sits behind a profile: a plain `up --build` would keep using its old image
docker compose --profile seed build

echo "==> Starting (the database schema is brought up to date first)"
if ! docker compose up -d --remove-orphans --wait --wait-timeout 300; then
  echo "The app did not become healthy. Last log lines:"
  docker compose logs --tail=60 app
  exit 1
fi

echo "==> Database rights for restores, council structure and owner account (only what is missing)"
docker compose exec -T db sh -c 'exec mariadb -uroot -p"$MARIADB_ROOT_PASSWORD"' < deploy/db/restore-grant.sql
docker compose --profile seed run --rm seed

if [ -d /etc/cron.d ] && [ "$(id -u)" = 0 ]; then
  printf '%s\n' "SHELL=/bin/bash" "PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin" \
    "*/5 * * * * root bash $PWD/scripts/run-job.sh email >/dev/null 2>&1" \
    "7 * * * * root bash $PWD/scripts/run-job.sh escalate >/dev/null 2>&1" > /etc/cron.d/ruwa-approvals
  chmod 644 /etc/cron.d/ruwa-approvals
fi

docker image prune -f >/dev/null
docker compose ps
echo "==> Done: $(value APP_URL)"
