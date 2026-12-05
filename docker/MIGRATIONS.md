# Database migrations

`docker/init-db` remains the source of schema files and initializes a new
PostgreSQL volume. PostgreSQL only executes that directory on first boot, so
`db-migrations` owns upgrades for an existing `postgres_data` volume.

The job is part of `docker compose up`. It records the filename and SHA-256
checksum in `schema_migrations`, applies each unapplied migration in numeric
order, and refuses to run if an already-applied file was edited. This makes a
deploy repeatable and prevents a partial manual `psql` step from being hidden.

The migration ledger starts at version 22. Files 00-21 are the legacy initdb
baseline and are deliberately not replayed against an existing database.

Each migration file and its ledger row are applied by one
`psql --single-transaction` call with `ON_ERROR_STOP=1`: a failing file rolls
back completely and leaves no ledger row, so the next run retries it cleanly.
Consequently a migration must not contain its own `BEGIN`/`COMMIT` or
statements that cannot run inside a transaction (`CREATE INDEX CONCURRENTLY`,
`VACUUM`, `CREATE DATABASE`).

Known exception: `49-platform-settings-vi-labels.sql` wraps its statements in
its own `BEGIN;` ... `COMMIT;`. Under `--single-transaction` that `COMMIT` ends
the runner's transaction early, so the `INSERT INTO schema_migrations` that
follows runs in autocommit mode and is no longer atomic with the file. The file
only contains idempotent `UPDATE ... WHERE key = ...` statements, so a re-run
after a failure in that window is harmless. Do not copy this pattern into new
migrations.

Version 22 is used by two legacy files (`22-answer-submission-turn-id.sql`,
`22-rich-media-recovery.sql`). The ledger keys on the full file name, so both
keep their names and apply in file-name order; renaming either would make the
runner apply it again under the new name. The runner refuses any other
duplicated version.

## Demo seed (`SEED_DEMO_DATA`)

Demo accounts with public passwords (`hr@example.com`, `admin@example.com`) and
demo data live in `docker/seed/`, not in `init-db/`. The runner applies them
after the migrations, on every run, only when `SEED_DEMO_DATA=true` (default
`false`; any other value is rejected). Seed files are idempotent and are not
recorded in the ledger.

- `init-db/07-system-template-owner.sql` creates `admin@example.com` as a
  role-less placeholder with a random password, because the immutable
  migration 28 attributes the system mail templates to that user. The demo
  seed promotes only that placeholder to the demo admin.
- The former `29-development-demo-data.sql` moved to `docker/seed/`; its
  mail-template body fixes, which every environment needs, are in
  `34-mail-template-body-fixes.sql` (guarded, so a no-op where 29 already ran).
  Databases that applied 29 keep its ledger row; the runner ignores ledger
  rows whose file no longer exists.
- With seeding off, the runner warns when an older volume still holds the demo
  accounts with their published passwords; change or delete them before
  exposing that database.

## Google Sign-In (migration 58)

`58-google-sign-in.sql` adds `user_google_identities` (`user_id` primary key,
`google_sub` unique). It is additive and idempotent; no data is backfilled.

## STT accuracy defaults (migration 59)

`59-stt-accuracy-defaults.sql` moves `stt.beam_size` from `2` to `5`, but only
where the row still holds the old shipped default (`WHERE value = '2'`), so an
administrator's tuned value is kept. The final decode really runs beam search
since job 008; the live STT bench (`scripts/system-tests/run_stt_bench.sh`)
backs the choice.

## Adding a migration

1. Add an immutable, idempotent `NN-description.sql` file to `docker/init-db`,
   using the next free number.
2. Never edit a migration after it has been deployed; add a new higher-numbered
   file for a correction.
3. Keep any data transformation safe to rerun or guard it with the schema/data
   checks it needs.
4. Run `docker compose up db-migrations` locally before deploying. Application
   services wait for this job during a normal `docker compose up`.

For an exceptional recovery, run the migration job again rather than copying
SQL into an interactive shell:

```sh
docker compose run --rm db-migrations
```

Runner behaviour is covered by `bash docker/tests/run-migrations.test.sh`
(fake `psql`) and, against a real PostgreSQL, by the `migrations` CI job.
