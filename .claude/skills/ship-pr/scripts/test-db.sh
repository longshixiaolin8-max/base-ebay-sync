#!/bin/bash
# Creates the local test database when it is missing (a new container has none).
# Local only: the role and password are throwaway values, as in CI.
set -eu
cd "$(git rev-parse --show-toplevel)/packages/db/migrations"
service postgresql start >/dev/null 2>&1 || true; for _ in $(seq 20); do pg_isready -q -h localhost && break; sleep 1; done
DB=${1:-v2test}; URL=postgres://cutest:cutest@localhost:5432/$DB
psql "$URL" -Atc 'select 1' >/dev/null 2>&1 && { echo "$DB exists"; exit 0; }
su postgres -c "psql -qc \"do \\\$\\\$ begin create role cutest superuser login password 'cutest'; exception when duplicate_object then null; end \\\$\\\$\"" 
su postgres -c "createdb -O cutest $DB"
for f in $(ls ./*.sql | sort -V); do psql "$URL" -q -v ON_ERROR_STOP=1 -f "$f" >/dev/null; done
echo "$DB ready: $(ls ./*.sql | wc -l) migrations"
