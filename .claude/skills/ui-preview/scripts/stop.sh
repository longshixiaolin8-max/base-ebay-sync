#!/bin/bash
# Stops only what start.sh started. The pid files are emptied, so a second run stops nothing.
RUN=${UI_PREVIEW_DIR:-/tmp/ui-preview}
[ -s "$RUN/next.pid" ] && kill -- "-$(cat "$RUN/next.pid")" 2>/dev/null
[ -s "$RUN/supabase.pid" ] && kill "$(cat "$RUN/supabase.pid")" 2>/dev/null
[ -d "$RUN" ] && : >"$RUN/next.pid" && : >"$RUN/supabase.pid"
echo stopped
