-- Refresh tokens moved from PostgreSQL to Redis.
--
-- They are now stored as `refresh_token:<sha256(token)>` keys whose Redis TTL
-- enforces expiry, and rotation deletes the key on redemption. Keeping a
-- duplicate copy in PostgreSQL would only add a table to keep clean.
--
-- Safe on fresh volumes too: 01-schema.sql no longer creates the table.
DROP TABLE IF EXISTS refresh_tokens;
