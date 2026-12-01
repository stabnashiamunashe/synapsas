#!/usr/bin/env bash
# The one command to run on the server. Pulls the latest code, rebuilds and restarts the Docker stack (app on :3443,
# PostgreSQL 16), waits until the app has synced the database schema, and runs the clean-install seed
# (prisma/seed-admin.ts: the organisation, the administrator and the Agency's four form workflows; idempotent).
#   bash scripts/deploy-docker.sh
set -euo pipefail
cd "$(dirname "$0")/.."

# Pull first, then start again from the version just pulled: bash reads a script as it runs, so carrying on in a file
# that git has just rewritten would execute a mix of old and new lines.
if [ "${1:-}" != "--pulled" ]; then
  echo "==> Pulling latest code"
  git pull --ff-only
  exec bash "$0" --pulled
fi

if [ ! -f .env ]; then
  cp .env.docker.example .env
  echo ".env created from .env.docker.example. Set DB_PASSWORD, AUTH_SECRET, APP_URL, DOMAIN and the ADMIN_* values, then re-run."
  exit 1
fi
for v in DB_PASSWORD AUTH_SECRET; do
  if ! grep -Eq "^$v=.+" .env || grep -Eq "^$v=change-me" .env; then
    echo "Set $v in .env before deploying."
    exit 1
  fi
done
if grep -Eq '^DB_PASSWORD=.*[^A-Za-z0-9_.-]' .env; then
  echo "DB_PASSWORD may only contain letters, digits, '.', '_' and '-' (it is placed inside the database URL)."
  exit 1
fi

echo "==> Building images (app and seed)"
# The seed service sits behind a profile, so a plain `up --build` never rebuilds it and `run` would keep using the
# image from the first deploy, i.e. an old copy of the seed scripts. Build both explicitly on every deploy.
docker compose --profile seed build

echo "==> Starting containers"
docker compose up -d --remove-orphans

echo "==> Waiting for the app to come up (it syncs the database schema on start)"
app_id="$(docker compose ps -q app)"
for _ in $(seq 1 60); do
  state="$(docker inspect --format '{{if .State.Health}}{{.State.Health.Status}}{{else}}{{.State.Status}}{{end}}' "$app_id" 2>/dev/null || true)"
  if [ "$state" = "healthy" ]; then break; fi
  if [ "$state" = "exited" ] || [ "$state" = "dead" ]; then
    echo "The app container stopped. Last log lines:"; docker compose logs --tail=40 app; exit 1
  fi
  sleep 5
done
if [ "${state:-}" != "healthy" ]; then
  echo "The app is not healthy yet (state: ${state:-unknown}). Continuing; check 'docker compose logs app' if it stays that way."
fi

echo "==> Seed: organisation, administrator and the four form workflows (creates only what is missing)"
if ! docker compose --profile seed run --rm seed; then
  echo "The seed step failed (see the lines above). The app is running; fix the cause and re-run this script."
  exit 1
fi

echo "==> Pruning old images"
docker image prune -f >/dev/null

docker compose ps
echo "==> Done. App: http://$(hostname -I | awk '{print $1}'):3443  and  https://$(grep -E '^DOMAIN=' .env | cut -d= -f2)"
