#!/usr/bin/env bash
# Sync-engine load test (V14.2): seeds each scenario once with the current code, then
# measures one simulated hour per code version on a copy of the seeded database.
#
#   PGURL=postgresql://test:test@localhost:5432 tests/sync-load/run.sh <out-dir> name=<checkout> [name=<checkout> ...]
#
# Each <checkout> must be built (pnpm -r run build). Scenarios: SCENARIOS="free:standard ...".
set -euo pipefail
OUT=${1:?out dir}; shift
PGURL=${PGURL:-postgresql://test:test@localhost:5432}
SCENARIOS=${SCENARIOS:-"50:1 100:1 200:1 500:1 500:0"}
HERE=$(cd "$(dirname "$0")" && pwd)
REPO=$(cd "$HERE/../.." && pwd)
mkdir -p "$OUT"
for sc in $SCENARIOS; do
  free=${sc%%:*}; std=${sc##*:}
  tpl="syncload_tpl_${free}_${std}"
  psql "$PGURL/postgres" -qc "DROP DATABASE IF EXISTS $tpl" -c "CREATE DATABASE $tpl"
  for f in "$REPO"/packages/db/migrations/*.sql; do psql -q "$PGURL/$tpl" -v ON_ERROR_STOP=1 -f "$f" >/dev/null; done
  DATABASE_URL="$PGURL/$tpl" node "$HERE/src/run.mjs" seed --free "$free" --standard "$std" | tee "$OUT/seed-${free}-${std}.log"
  for pair in "$@"; do
    name=${pair%%=*}; root=${pair#*=}
    run="syncload_${name}_${free}_${std}"
    psql "$PGURL/postgres" -qc "DROP DATABASE IF EXISTS $run" -c "CREATE DATABASE $run TEMPLATE $tpl"
    DATABASE_URL="$PGURL/$run" node "$HERE/src/run.mjs" measure --free "$free" --standard "$std" --root "$root" --out "$OUT/${name}-${free}-${std}.json" > "$OUT/${name}-${free}-${std}.log" 2>&1 || echo "run $name $sc failed (see log)"
    psql "$PGURL/postgres" -qc "DROP DATABASE IF EXISTS $run"
  done
  psql "$PGURL/postgres" -qc "DROP DATABASE IF EXISTS $tpl"
done
