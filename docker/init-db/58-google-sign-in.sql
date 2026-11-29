-- 58: Google Sign-In (OpenID Connect).
-- One row links a platform user to one Google account. `google_sub` is the
-- stable Google subject id (never the email, which Google users can change).
-- Both columns are UNIQUE: a Google account maps to one user and a user to one
-- Google account. Idempotent; the runner wraps the file in one transaction.

CREATE TABLE IF NOT EXISTS user_google_identities (
  user_id UUID PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  google_sub VARCHAR(255) NOT NULL UNIQUE,
  email VARCHAR(255) NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  last_login_at TIMESTAMPTZ
);
