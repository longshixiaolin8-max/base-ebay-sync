#!/bin/bash
# Starts the fake Supabase and the admin app on localhost with throwaway values.
set -eu
HERE=$(cd "$(dirname "$0")" && pwd); RUN=${UI_PREVIEW_DIR:-/tmp/ui-preview}; mkdir -p "$RUN"
cd "$HERE/../../../../apps/admin"
if curl -s -o /dev/null localhost:3000; then echo "port 3000 is already in use"; exit 1; fi
node "$HERE/fake-supabase.mjs" >"$RUN/supabase.log" 2>&1 & echo $! >"$RUN/supabase.pid"
export SUPABASE_URL=http://127.0.0.1:54321 NEXT_PUBLIC_SUPABASE_URL=http://127.0.0.1:54321
export SUPABASE_SERVICE_ROLE_KEY=local-only NEXT_PUBLIC_SUPABASE_ANON_KEY=local-only NEXT_PUBLIC_API_BASE_URL=
export ADMIN_APP_URL=http://localhost:3000 ENCRYPTION_MASTER_KEY=$(openssl rand -hex 32) NEXT_TELEMETRY_DISABLED=1
# No database on purpose: every /admin call is answered by the preview script.
unset DATABASE_URL
setsid pnpm exec next dev -p 3000 >"$RUN/next.log" 2>&1 & echo $! >"$RUN/next.pid"
for _ in $(seq 60); do curl -s -o /dev/null localhost:3000 && { echo "ready: http://localhost:3000 (logs in $RUN)"; exit 0; }; sleep 1; done
echo "did not start"; tail -20 "$RUN/next.log"; exit 1
