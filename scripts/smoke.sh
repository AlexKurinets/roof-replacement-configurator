#!/usr/bin/env bash
# Runs every command the README documents against the running Compose stack.
set -euo pipefail
cd "$(dirname "$0")/.."
mkdir -p .smoke

echo "== seeded measurement history (CLI)"
docker compose exec -T api node dist/cli.js report accuracy > .smoke/accuracy.json
cat .smoke/accuracy.json
node -e 'const r=JSON.parse(require("fs").readFileSync(".smoke/accuracy.json","utf8")); if(r.jobs<400||r.withinShare<0.84||r.withinShare>0.86){console.error("unexpected accuracy report");process.exit(1)}'

echo "== outbox worker, one pass (CLI)"
docker compose exec -T worker node dist/cli.js worker

echo "== homeowner and admin flow"
node scripts/smoke.mjs

echo "== pipeline report (CLI)"
docker compose exec -T api node dist/cli.js report pipeline > .smoke/pipeline.json
grep -q '"verified"' .smoke/pipeline.json
echo "smoke.sh passed"
