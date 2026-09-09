#!/bin/sh
# Apply forward-only application migrations to both fresh and existing volumes.
#
# PostgreSQL's /docker-entrypoint-initdb.d is intentionally kept for first boot,
# but it never runs again after postgres_data exists.  This job owns the upgrade
# path from the last pre-ledger migration (21) onward.
set -eu

: "${POSTGRES_HOST:=postgres}"
: "${POSTGRES_PORT:=5432}"
: "${POSTGRES_DB:=interview_platform}"
: "${POSTGRES_USER:=interview}"
: "${POSTGRES_PASSWORD:?POSTGRES_PASSWORD is required}"
: "${MIGRATION_MIN_VERSION:=22}"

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

for file in /migrations/[0-9][0-9]-*.sql; do
  [ -f "$file" ] || continue
  name=$(basename "$file")
  version=${name%%-*}

  # Versions 00-21 predate the migration ledger and are handled by initdb.
  # Do not retroactively replay them against an existing database.
  if [ "$version" -lt "$MIGRATION_MIN_VERSION" ]; then
    continue
  fi

  checksum=$(sha256sum "$file" | awk '{print $1}')
  applied_checksum=$(psql_base --tuples-only --no-align \
    --command "SELECT checksum FROM schema_migrations WHERE name = '$name';")

  if [ -n "$applied_checksum" ]; then
    if [ "$applied_checksum" != "$checksum" ]; then
      echo "FATAL: migration checksum changed after application: $name" >&2
      exit 1
    fi
    echo "Migration already applied: $name"
    continue
  fi

  echo "Applying migration: $name"
  psql_base --file "$file"
  psql_base --command \
    "INSERT INTO schema_migrations (name, checksum) VALUES ('$name', '$checksum');"
done

echo "Database migrations are current"
