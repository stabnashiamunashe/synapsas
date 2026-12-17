#!/usr/bin/env bash
# Runs one scheduled job inside the app container (called from /etc/cron.d/ruwa-approvals).
#   run-job.sh email      e-mail retries and digests, every 5 minutes
#   run-job.sh escalate   overdue approvals, cases, advances and licences, every hour
set -euo pipefail
cd "$(dirname "$0")/.."
case "${1:-}" in email|escalate) ;; *) echo "usage: run-job.sh email|escalate" >&2; exit 2 ;; esac
docker compose exec -T -e JOB="$1" app sh -c 'curl -fsS -m 240 -o /dev/null -H "Authorization: Bearer $CRON_SECRET" "http://127.0.0.1:3000/api/cron/$JOB"'
