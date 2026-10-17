-- System owner for the built-in mail templates.
--
-- Migration 28-mail-authoring.sql (immutable: it is recorded with a checksum
-- in schema_migrations) attributes the system mail templates to the user
-- `admin@example.com` and aborts if that row is missing.  Demo accounts with
-- known passwords are now opt-in (SEED_DEMO_DATA=true, see docker/seed/), so
-- every database gets this placeholder instead:
--   * random, never-disclosed bcrypt password  -> nobody can log in with it;
--   * no roles and no organization membership  -> no privileges even if it could.
-- docker/seed/10-seed-accounts.sql upgrades this exact placeholder into the
-- demo admin when demo seeding is enabled.
-- Idempotent: safe to re-run.

CREATE EXTENSION IF NOT EXISTS pgcrypto;

INSERT INTO users (email, password_hash, roles)
VALUES (
  'admin@example.com',
  crypt(encode(gen_random_bytes(32), 'hex'), gen_salt('bf', 10)),
  ARRAY[]::TEXT[]
)
ON CONFLICT (email) DO NOTHING;
