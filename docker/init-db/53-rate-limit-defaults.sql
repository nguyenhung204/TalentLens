-- 53: make rate_limit_config safe to seed, then seed conservative defaults.
-- http_method: NULL = any method. exempt = allowlist row (never throttled).
-- Patterns match the Express route template (e.g. /cv/:fileId/analyze) with
-- '*' as a wildcard; the most specific (longest literal) matching row wins.
-- Routes that already carry @RouteThrottle (auth, invites, mail bulk-send/
-- preview/resend) are intentionally not seeded here. Candidate interview
-- (/interviews, /media), /health, /internal, /auth/refresh and socket.io are
-- never throttled (built into RateLimitService). Safe to re-run; edits to
-- seeded rows are preserved (ON CONFLICT DO NOTHING). Applied without restart
-- within ~60s.

ALTER TABLE rate_limit_config
    ADD COLUMN IF NOT EXISTS http_method VARCHAR(10),
    ADD COLUMN IF NOT EXISTS exempt BOOLEAN NOT NULL DEFAULT FALSE;

-- Drop accidental duplicates (keep one row) so the unique index can be built.
DELETE FROM rate_limit_config a
USING rate_limit_config b
WHERE a.ctid > b.ctid
  AND a.endpoint_pattern = b.endpoint_pattern
  AND COALESCE(a.http_method, '') = COALESCE(b.http_method, '');

CREATE UNIQUE INDEX IF NOT EXISTS uq_rate_limit_config_pattern_method
    ON rate_limit_config (endpoint_pattern, (COALESCE(http_method, '')));

INSERT INTO rate_limit_config (endpoint_pattern, http_method, max_requests, window_seconds)
VALUES
    -- Per-user (IP when anonymous) catch-all: ~10 req/s sustained.
    ('/*',                                   NULL,   600, 60),
    -- Expensive / abuse-prone POSTs
    ('/cv/upload-url',                       'POST',  30, 60),
    ('/cv/confirm-upload',                   'POST',  30, 60),
    ('/cv/*/analyze',                        'POST',  20, 60),
    ('/cv/*/match/*',                        'POST',  30, 60),
    ('/files/*',                             'POST',  60, 60),
    ('/campaigns/with-jd',                   'POST',  20, 60),
    ('/campaigns/*/questions/ai-propose',    'POST',  10, 60),
    ('/mail/ai/*',                           'POST',  20, 60)
ON CONFLICT (endpoint_pattern, (COALESCE(http_method, ''))) DO NOTHING;
