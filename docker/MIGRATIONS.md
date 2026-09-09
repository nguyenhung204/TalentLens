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

## Adding a migration

1. Add an immutable, idempotent `NN-description.sql` file to `docker/init-db`.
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
