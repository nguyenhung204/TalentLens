#!/bin/sh
# Apply forward-only application migrations to both fresh and existing volumes.
#
# PostgreSQL's /docker-entrypoint-initdb.d is intentionally kept for first boot,
# but it never runs again after postgres_data exists.  This job owns the upgrade
# path from the last pre-ledger migration (21) onward.
#
# Each migration and its schema_migrations ledger row are applied in ONE
# transaction (psql --single-transaction + ON_ERROR_STOP): a failing file
# leaves neither partial schema changes nor a ledger entry behind.
#
# Demo seed files (SEED_DIR) are applied only when SEED_DEMO_DATA=true.
set -eu

: "${POSTGRES_HOST:=postgres}"
: "${POSTGRES_PORT:=5432}"
: "${POSTGRES_DB:=interview_platform}"
: "${POSTGRES_USER:=interview}"
: "${POSTGRES_PASSWORD:?POSTGRES_PASSWORD is required}"
: "${MIGRATION_MIN_VERSION:=22}"
: "${MIGRATIONS_DIR:=/migrations}"
: "${SEED_DIR:=/seed}"
: "${SEED_DEMO_DATA:=false}"

# Two files predate the duplicate-version check and share version 22.  The
# ledger keys on the full file name, so both stay as they are; they apply in
# file-name order.  Any other duplicated version is a mistake.
LEGACY_DUPLICATE_VERSIONS="22"

export PGPASSWORD="$POSTGRES_PASSWORD"

psql_base() {
  psql \
    --host "$POSTGRES_HOST" \
    --port "$POSTGRES_PORT" \
    --username "$POSTGRES_USER" \
    --dbname "$POSTGRES_DB" \
    --set ON_ERROR_STOP=1 \
    "$@"
}

case "$SEED_DEMO_DATA" in
  true | false) ;;
  *)
    echo "FATAL: SEED_DEMO_DATA must be 'true' or 'false' (got '$SEED_DEMO_DATA')" >&2
    exit 1
    ;;
esac

duplicate_versions=$(
  for file in "$MIGRATIONS_DIR"/[0-9][0-9]-*.sql; do
    [ -f "$file" ] || continue
    name=$(basename "$file")
    echo "${name%%-*}"
  done | sort | uniq -d
)
for version in $duplicate_versions; do
  case " $LEGACY_DUPLICATE_VERSIONS " in
    *" $version "*) ;;
    *)
      echo "FATAL: more than one migration uses version $version; give the new file the next free number" >&2
      exit 1
      ;;
  esac
done

psql_base <<'SQL'
DO $$
BEGIN
  IF to_regclass('public.interview_sessions') IS NULL
     OR to_regclass('public.interview_media') IS NULL
     OR to_regclass('public.platform_settings') IS NULL THEN
    RAISE EXCEPTION
      'Database is below migration baseline 21; restore/upgrade it before running forward migrations';
  END IF;
END $$;

CREATE TABLE IF NOT EXISTS schema_migrations (
  name TEXT PRIMARY KEY,
  checksum CHAR(64) NOT NULL,
  applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
SQL

for file in "$MIGRATIONS_DIR"/[0-9][0-9]-*.sql; do
  [ -f "$file" ] || continue
  name=$(basename "$file")
  version=${name%%-*}

  # Versions 00-21 predate the migration ledger and are handled by initdb.
  # Do not retroactively replay them against an existing database.
  if [ "$version" -lt "$MIGRATION_MIN_VERSION" ]; then
    continue
  fi

  # The ledger stores the LF form; the raw form is still accepted because
  # older rows hashed whatever line endings the checkout had (autocrlf).
  checksum=$(tr -d '\r' < "$file" | sha256sum | awk '{print $1}')
  raw_checksum=$(sha256sum "$file" | awk '{print $1}')
  applied_checksum=$(psql_base --tuples-only --no-align \
    --command "SELECT checksum FROM schema_migrations WHERE name = '$name';")

  if [ -n "$applied_checksum" ]; then
    if [ "$applied_checksum" != "$checksum" ] && [ "$applied_checksum" != "$raw_checksum" ]; then
      echo "FATAL: migration checksum changed after application: $name" >&2
      exit 1
    fi
    echo "Migration already applied: $name"
    continue
  fi

  echo "Applying migration: $name"
  # --single-transaction wraps every -f/-c below in one BEGIN/COMMIT, so the
  # ledger row commits only together with the migration itself.
  psql_base --single-transaction \
    --file "$file" \
    --command "INSERT INTO schema_migrations (name, checksum) VALUES ('$name', '$checksum');"
done

echo "Database migrations are current"

if [ "$SEED_DEMO_DATA" = "true" ]; then
  echo "SEED_DEMO_DATA=true: applying demo seed (accounts with PUBLIC passwords)"
  for file in "$SEED_DIR"/[0-9][0-9]-*.sql; do
    [ -f "$file" ] || continue
    echo "Applying seed: $(basename "$file")"
    psql_base --single-transaction --file "$file"
  done
  echo "Demo seed applied"
else
  # Volumes created before demo seeding became opt-in still hold the demo
  # accounts with their published passwords.  Say so instead of guessing
  # whether deleting them is safe.  The check is advisory: it never fails the
  # job.  Only pgcrypto-made ($2a$) hashes are tested; app-made hashes mean the
  # password was changed through the product.
  if ! exposed=$(psql_base --tuples-only --no-align <<'SQL'
SELECT string_agg(u.email, ', ' ORDER BY u.email)
FROM users u
JOIN (VALUES ('hr@example.com', 'Hr@123456'), ('admin@example.com', 'Admin@123456'))
  AS demo(email, password) ON demo.email = u.email
WHERE CASE
        WHEN u.password_hash LIKE '$2a$%'
          THEN u.password_hash = crypt(demo.password, u.password_hash)
        ELSE FALSE
      END;
SQL
  ); then
    echo "WARNING: could not check for demo accounts with published passwords" >&2
    exposed=""
  fi
  if [ -n "$exposed" ]; then
    echo "WARNING: demo accounts with published passwords exist: $exposed." >&2
    echo "WARNING: change their passwords or delete them before exposing this database." >&2
  fi
fi
