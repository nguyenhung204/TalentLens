#!/usr/bin/env bash
# Behavioural tests for docker/run-migrations.sh against a fake `psql`.
#
# The fake records every invocation and keeps a file-backed ledger, so the
# tests can assert ordering, the single-transaction contract (migration file
# and ledger INSERT in the same psql call wrapped by --single-transaction),
# the duplicate-version guard and the SEED_DEMO_DATA guard without a live
# PostgreSQL.  Real SQL is exercised by the `migrations` CI job.
#
# Usage: bash docker/tests/run-migrations.test.sh
set -euo pipefail

ROOT=$(cd "$(dirname "$0")/../.." && pwd)
RUNNER=${RUNNER:-"$ROOT/docker/run-migrations.sh"}
WORK=$(mktemp -d)
trap 'rm -rf "$WORK"' EXIT

mkdir -p "$WORK/bin"
cat >"$WORK/bin/psql" <<'FAKE'
#!/usr/bin/env bash
# Fake psql: log argv, emulate the ledger and the advisory demo-account query.
set -u
single=0; file=""; cmd=""
args=("$@")
for ((i = 0; i < ${#args[@]}; i++)); do
  case "${args[$i]}" in
    --single-transaction) single=1 ;;
    --file) file="${args[$((i + 1))]}" ;;
    --command) cmd="${args[$((i + 1))]}" ;;
  esac
done
printf 'single=%s file=%s cmd=%s\n' "$single" "$(basename "${file:-none}")" "$cmd" >>"$FAKE_LOG"

if [ -n "$file" ] && [ "$(basename "$file")" = "${FAKE_FAIL_FILE:-}" ]; then
  echo "ERROR: simulated failure in $file" >&2
  exit 3
fi
case "$cmd" in
  "SELECT checksum FROM schema_migrations WHERE name = '"*)
    name=${cmd#*name = \'}; name=${name%%\'*}
    grep "^$name " "$FAKE_LEDGER" 2>/dev/null | awk '{print $2}'
    exit 0 ;;
  "INSERT INTO schema_migrations"*)
    rest=${cmd#*VALUES (\'}; name=${rest%%\'*}
    sum=${rest#*, \'}; sum=${sum%%\'*}
    echo "$name $sum" >>"$FAKE_LEDGER"
    exit 0 ;;
esac
if [ -z "$file" ] && [ -z "$cmd" ]; then
  sql=$(cat)
  case "$sql" in *string_agg*) printf '%s\n' "${FAKE_EXPOSED:-}" ;; esac
fi
exit 0
FAKE
chmod +x "$WORK/bin/psql"

PASS=0
FAIL=0
ok() { PASS=$((PASS + 1)); echo "ok   - $1"; }
not_ok() { FAIL=$((FAIL + 1)); echo "FAIL - $1"; }
check() { if eval "$2"; then ok "$1"; else not_ok "$1"; fi; }

# run <case-name> [ENV=VALUE ...] — runs the real runner with the fake psql.
run() {
  local name=$1; shift
  CASE_DIR="$WORK/$name"
  mkdir -p "$CASE_DIR"
  : >"$CASE_DIR/log"
  set +e
  env PATH="$WORK/bin:$PATH" POSTGRES_PASSWORD=test \
    MIGRATIONS_DIR="${MIGRATIONS_DIR:-$ROOT/docker/init-db}" SEED_DIR="$ROOT/docker/seed" \
    FAKE_LOG="$CASE_DIR/log" FAKE_LEDGER="${LEDGER:-$CASE_DIR/ledger}" \
    "$@" sh "$RUNNER" >"$CASE_DIR/out" 2>"$CASE_DIR/err"
  STATUS=$?
  set -e
}

expected_migrations=$(cd "$ROOT/docker/init-db" && for f in [0-9][0-9]-*.sql; do
  v=${f%%-*}; [ "$((10#$v))" -ge 22 ] && echo "$f"; done)
expected_count=$(echo "$expected_migrations" | wc -l | tr -d ' ')

# 1. Fresh ledger, demo seeding off (default).
run fresh
check "fresh: exits 0" '[ "$STATUS" -eq 0 ]'
applied=$(grep -c '^single=1 file=[0-9][0-9]-.*\.sql cmd=INSERT INTO schema_migrations' "$CASE_DIR/log" || true)
check "fresh: every migration >= 22 applied with its ledger row in one --single-transaction call ($expected_count)" \
  '[ "$applied" -eq "$expected_count" ]'
check "fresh: no psql call applies a migration file outside a transaction" \
  '! grep -q "^single=0 file=[0-9]" "$CASE_DIR/log"'
check "fresh: pre-ledger files (< 22) are not replayed" \
  '! grep -qE "file=(0[0-9]|1[0-9]|2[01])-" "$CASE_DIR/log"'
check "fresh: migrations applied in file-name order" \
  '[ "$(sed -n "s/^single=1 file=\([^ ]*\) .*/\1/p" "$CASE_DIR/log")" = "$expected_migrations" ]'
check "fresh: both legacy version-22 files applied" \
  'grep -q "file=22-answer-submission-turn-id.sql" "$CASE_DIR/log" && grep -q "file=22-rich-media-recovery.sql" "$CASE_DIR/log"'
check "fresh: demo migration 29 no longer exists in init-db" \
  '! grep -q "29-development-demo-data" "$CASE_DIR/log"'
check "seed off: no seed file applied" '! grep -q "seed-accounts\|development-demo-data" "$CASE_DIR/log"'
check "seed off: no warning without exposed demo accounts" '! grep -q WARNING "$CASE_DIR/err"'

# 2. Re-run on the same ledger is a no-op.
LEDGER="$WORK/fresh/ledger" run rerun
check "rerun: exits 0" '[ "$STATUS" -eq 0 ]'
check "rerun: nothing re-applied" '! grep -q "cmd=INSERT" "$CASE_DIR/log"'
check "rerun: reports already applied" \
  '[ "$(grep -c "Migration already applied" "$CASE_DIR/out")" -eq "$expected_count" ]'

# 3. Edited migration after application is refused.
sed 's/ [0-9a-f]\{64\}$/ 0000000000000000000000000000000000000000000000000000000000000000/' \
  "$WORK/fresh/ledger" >"$WORK/tampered-ledger"
LEDGER="$WORK/tampered-ledger" run tampered
check "checksum drift: exits non-zero" '[ "$STATUS" -ne 0 ]'
check "checksum drift: FATAL message" 'grep -q "FATAL: migration checksum changed" "$CASE_DIR/err"'

# 4. Demo seeding on: seeds run after all migrations, in order.
run seeded SEED_DEMO_DATA=true
check "seed on: exits 0" '[ "$STATUS" -eq 0 ]'
check "seed on: seed files applied in order inside transactions" \
  '[ "$(sed -n "s/^single=1 file=\([0-9][0-9]-[^ ]*\) cmd=$/\1/p" "$CASE_DIR/log")" = "$(printf "10-seed-accounts.sql\n20-development-demo-data.sql")" ]'
last_migration_line=$(grep -n "cmd=INSERT INTO schema_migrations" "$CASE_DIR/log" | tail -1 | cut -d: -f1)
first_seed_line=$(grep -n "file=10-seed-accounts.sql" "$CASE_DIR/log" | cut -d: -f1)
check "seed on: seeds applied after the last migration" '[ "$first_seed_line" -gt "$last_migration_line" ]'

# 5. Invalid flag value fails fast before touching the database.
run badflag SEED_DEMO_DATA=yes
check "invalid SEED_DEMO_DATA: exits non-zero" '[ "$STATUS" -ne 0 ]'
check "invalid SEED_DEMO_DATA: no psql call" '[ ! -s "$CASE_DIR/log" ]'

# 6. Existing volume with the old published demo passwords -> warning only.
run exposed FAKE_EXPOSED="admin@example.com, hr@example.com"
check "exposed demo accounts: still exits 0" '[ "$STATUS" -eq 0 ]'
check "exposed demo accounts: warning names them" 'grep -q "WARNING: demo accounts with published passwords exist: admin@example.com, hr@example.com" "$CASE_DIR/err"'

# 7. A failing migration stops the run and records no ledger row.
run failing FAKE_FAIL_FILE=24-event-dead-letters.sql
check "failing migration: exits non-zero" '[ "$STATUS" -ne 0 ]'
check "failing migration: no ledger row for the failed file" '! grep -q "^24-event-dead-letters.sql " "$CASE_DIR/ledger"'
check "failing migration: later files not attempted" '! grep -q "file=25-" "$CASE_DIR/log"'

# 8. A new duplicated version (other than legacy 22) is rejected.
mkdir -p "$WORK/dup-migrations"
cp "$ROOT"/docker/init-db/*.sql "$WORK/dup-migrations/"
echo "SELECT 1;" >"$WORK/dup-migrations/33-duplicate-number.sql"
MIGRATIONS_DIR="$WORK/dup-migrations" run duplicate
check "duplicate version: exits non-zero" '[ "$STATUS" -ne 0 ]'
check "duplicate version: FATAL names version 33" 'grep -q "more than one migration uses version 33" "$CASE_DIR/err"'
check "duplicate version: no psql call" '[ ! -s "$CASE_DIR/log" ]'

echo "# pass=$PASS fail=$FAIL"
[ "$FAIL" -eq 0 ]
