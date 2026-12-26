#!/bin/bash
# ship.sh <PR number> <head sha>   local checks, CI, squash-merge, deploy of the merge commit.
# ship.sh --check-only             local checks of the working tree; merges nothing.
set -u
cd "$(git rev-parse --show-toplevel)" || exit 1
LOG=${SHIP_LOG_DIR:-$(mktemp -d)}; mkdir -p "$LOG"; echo "logs: $LOG"
export DATABASE_URL=${DATABASE_URL:-postgres://cutest:cutest@localhost:5432/v2test}
R=repos/$(git remote get-url origin | sed -E 's#\.git$##; s#.*[:/]([^/]+/[^/]+)$#\1#')

GUARDED='^packages/db/migrations/|^packages/core/src/(pricing-registry|plan)|stripe|billing|quota|(^|/)package\.json$|^pnpm-lock\.yaml$|^\.github/|(^|/)wrangler\.jsonc$|(^|/)\.(env|dev\.vars)'

status() { gh api "$R/commits/$1/check-runs?per_page=100" --jq "[.check_runs[]|select(.name==\"$2\")|.status+\":\"+(.conclusion//\"\")]|join(\",\")" 2>/dev/null; }
# Waits up to 12 minutes for a check run; true only when every run of that name succeeded.
wait_for() {
  local s
  for _ in $(seq 1 90); do
    s=$(status "$1" "$2")
    case "$s" in
      "" | *queued* | *in_progress* | *waiting* | *pending* | *requested*) sleep 8 ;;
      *) echo "$2 $s (${1:0:7}) $(date -u +%H:%M:%SZ)"; ! tr ',' '\n' <<<"$s" | grep -qv '^completed:success$'; return ;;
    esac
  done
  echo "$2 timeout (${1:0:7})"; return 1
}

if [ "${1:-}" != "--check-only" ]; then
  [ $# = 2 ] || { echo "usage: ship.sh <PR number> <head sha> | --check-only"; exit 2; }
  PR=$1; HEAD_SHA=$2
  [ "$(git rev-parse HEAD)" = "$HEAD_SHA" ] && [ -z "$(git status --porcelain)" ] || { echo "the working tree is not exactly $HEAD_SHA"; exit 1; }
  INFO=$(gh api "$R/pulls/$PR" --jq '[.state,.base.ref,.head.sha,.head.ref]|join(" ")') || exit 1
  read -r state base sha ref <<<"$INFO"
  [ "$state $base $sha" = "open main $HEAD_SHA" ] || { echo "PR $PR is not open on main at this commit: $INFO"; exit 1; }
  case "$ref" in claude/*) ;; *) echo "not a claude/ branch: $ref"; exit 1 ;; esac
  git fetch -q origin main || exit 1
  # Checks run only on the PR, so what they checked must be what main becomes.
  git merge-base --is-ancestor origin/main "$HEAD_SHA" || { echo "main has moved: merge origin/main into the branch first"; exit 1; }
  if hit=$(git diff --name-only "origin/main...$HEAD_SHA" | grep -iE "$GUARDED") && [ "${ALLOW_GUARDED:-}" != 1 ]; then
    echo "guarded files, ask the user first:"; echo "$hit"; exit 1
  fi
fi

service postgresql start >/dev/null 2>&1; for _ in $(seq 20); do pg_isready -q -h localhost && break; sleep 1; done
psql "$DATABASE_URL" -Atc 'select 1' >/dev/null 2>&1 || { echo "no test database: run .claude/skills/ship-pr/scripts/test-db.sh"; exit 1; }
rm -rf apps/admin/.next apps/admin/.open-next
pnpm -r run build >"$LOG/build.log" 2>&1 || { echo "build failed"; tail -20 "$LOG/build.log"; exit 1; }
(pnpm -r run typecheck >"$LOG/type.log" 2>&1 && touch "$LOG/ok.type") &
(pnpm -r --if-present run lint >"$LOG/lint.log" 2>&1 && touch "$LOG/ok.lint") &
wait
(pnpm -r run test >"$LOG/test.log" 2>&1 && touch "$LOG/ok.test") &
(cd apps/admin && pnpm run cf:build >"$LOG/cf.log" 2>&1 && pnpm run cf:check >>"$LOG/cf.log" 2>&1 && touch "$LOG/ok.cf") &
wait
sed 's/\x1b\[[0-9;]*m//g' "$LOG/test.log" | grep -E "Tests +" | awk '{for(i=1;i<=NF;i++){if($i=="passed")p+=$(i-1); if($i=="failed")f+=$(i-1); if($i=="skipped")s+=$(i-1)}} END{print "tests passed",p+0,"failed",f+0,"skipped",s+0}'
for c in type lint test cf; do [ -e "$LOG/ok.$c" ] || { echo "$c failed"; tail -25 "$LOG/$c.log"; bad=1; }; done
[ -z "${bad:-}" ] || exit 1
echo "local checks ok"
[ "${1:-}" = "--check-only" ] && exit 0

wait_for "$HEAD_SHA" build-test || exit 1
wait_for "$(gh api "$R/commits/main" --jq .sha)" deploy || { echo "the previous deploy did not succeed; not merging on top of it"; exit 1; }
git fetch -q origin main && git merge-base --is-ancestor origin/main "$HEAD_SHA" || { echo "main moved during the checks; not merging"; exit 1; }
gh api -X POST "$R/pulls/$PR/ccr/ready_for_review" >/dev/null 2>&1
M=$(gh api -X PUT "$R/pulls/$PR/merge" -f merge_method=squash -f sha="$HEAD_SHA" --jq .sha) || { echo "merge refused: $M"; exit 1; }
echo "merged $M"
# The checks ran on the pull request; main only deploys (.github/workflows/ci.yml).
wait_for "$M" deploy || { echo "MERGED BUT NOT VERIFIED: open a revert PR if the deploy failed"; exit 1; }
echo "live and verified"
