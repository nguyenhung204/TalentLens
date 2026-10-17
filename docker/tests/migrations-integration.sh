#!/usr/bin/env bash
# End-to-end check of init-db + run-migrations.sh + demo seed guard against a
# real, EMPTY PostgreSQL database (CI service container or a throwaway local
# instance — never a database you care about).
#
# Required env: POSTGRES_HOST, POSTGRES_PORT, POSTGRES_DB, POSTGRES_USER,
# POSTGRES_PASSWORD (the user must be allowed to CREATE DATABASE, as the
# postgres image's POSTGRES_USER is).
set -euo pipefail

ROOT=$(cd "$(dirname "$0")/../.." && pwd)
export PGPASSWORD="$POSTGRES_PASSWORD"
export MIGRATIONS_DIR="$ROOT/docker/init-db" SEED_DIR="$ROOT/docker/seed"

q() {
  psql --host "$POSTGRES_HOST" --port "$POSTGRES_PORT" --username "$POSTGRES_USER" \
    --dbname "$POSTGRES_DB" --set ON_ERROR_STOP=1 --tuples-only --no-align "$@"
}
expect() {
  local label=$1 sql=$2 want=$3 got
  got=$(q --command "$sql")
  if [ "$got" != "$want" ]; then
    echo "FAIL - $label: expected '$want', got '$got'" >&2
    exit 1
  fi
  echo "ok   - $label"
}

# 1. First boot: emulate /docker-entrypoint-initdb.d (sorted, ON_ERROR_STOP).
for file in "$ROOT"/docker/init-db/*.sql; do
  q --file "$file" >/dev/null
done
echo "ok   - init-db applied on an empty database"

# 2. Migration job with demo seeding off (compose default).
SEED_DEMO_DATA=false sh "$ROOT/docker/run-migrations.sh"
expect "every ledgered migration recorded" \
  "SELECT count(*) FROM schema_migrations" \
  "$(cd "$ROOT/docker/init-db" && ls [0-9][0-9]-*.sql | awk -F- '$1 >= 22' | wc -l | tr -d ' ')"
expect "no demo HR account without SEED_DEMO_DATA" \
  "SELECT count(*) FROM users WHERE email = 'hr@example.com'" "0"
expect "template owner placeholder has no roles" \
  "SELECT roles = ARRAY[]::text[] FROM users WHERE email = 'admin@example.com'" "t"
expect "placeholder does not accept the demo password" \
  "SELECT password_hash = crypt('Admin@123456', password_hash) FROM users WHERE email = 'admin@example.com'" "f"
expect "system mail templates seeded by 28" \
  "SELECT count(*) > 0 FROM system_mail_templates" "t"
expect "34 body fixes applied (no literal \\n left)" \
  "SELECT count(*) FROM system_mail_templates WHERE content_snapshot->>'body' LIKE '%\\\\n%'" "0"

# 3. Re-run is a no-op.
out=$(SEED_DEMO_DATA=false sh "$ROOT/docker/run-migrations.sh")
grep -q "Database migrations are current" <<<"$out"
if grep -q "Applying migration" <<<"$out"; then
  echo "FAIL - re-run applied a migration again" >&2
  exit 1
fi
echo "ok   - re-run is idempotent"

# 4. Opt in to demo data (twice: seeds must be idempotent).
SEED_DEMO_DATA=true sh "$ROOT/docker/run-migrations.sh"
SEED_DEMO_DATA=true sh "$ROOT/docker/run-migrations.sh"
expect "demo admin promoted from placeholder" \
  "SELECT roles @> ARRAY['admin']::text[] AND password_hash = crypt('Admin@123456', password_hash) FROM users WHERE email = 'admin@example.com'" "t"
expect "demo HR account created once" \
  "SELECT count(*) FROM users WHERE email = 'hr@example.com'" "1"
expect "demo campaign created once" \
  "SELECT count(*) FROM campaigns WHERE title = 'Demo Backend Engineer'" "1"

# 5. Seeding off again warns about the published demo passwords.
out=$(SEED_DEMO_DATA=false sh "$ROOT/docker/run-migrations.sh" 2>&1)
grep -q "WARNING: demo accounts with published passwords exist" <<<"$out"
echo "ok   - warns about demo accounts when seeding is off"
echo "# migrations integration passed"
