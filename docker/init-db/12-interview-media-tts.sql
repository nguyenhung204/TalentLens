-- Allow persisted AI TTS clips in interview_media for offline PiP amix.
-- Constraint names vary by how the table was created; drop by catalog lookup.
-- Safe to re-run: drops matching CHECK constraints then re-adds named ones.
--
-- NOTE: docker/init-db only runs on an empty Postgres volume. Existing
-- environments must apply this file manually (psql / migration job).

BEGIN;

DO $$
DECLARE
  r RECORD;
BEGIN
  FOR r IN
    SELECT c.conname, c.conrelid::regclass AS tbl
    FROM pg_constraint c
    JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = ANY (c.conkey)
    WHERE c.contype = 'c'
      AND c.conrelid IN ('interview_media'::regclass, 'media_upload_reservations'::regclass)
      AND a.attname = 'media_type'
  LOOP
    EXECUTE format('ALTER TABLE %s DROP CONSTRAINT IF EXISTS %I', r.tbl, r.conname);
  END LOOP;
END $$;

ALTER TABLE interview_media
  DROP CONSTRAINT IF EXISTS interview_media_media_type_check;
ALTER TABLE interview_media
  ADD CONSTRAINT interview_media_media_type_check
  CHECK (media_type IN ('audio', 'video', 'screen', 'tts'));

ALTER TABLE media_upload_reservations
  DROP CONSTRAINT IF EXISTS media_upload_reservations_media_type_check;
ALTER TABLE media_upload_reservations
  ADD CONSTRAINT media_upload_reservations_media_type_check
  CHECK (media_type IN ('audio', 'video', 'screen', 'tts'));

COMMIT;
