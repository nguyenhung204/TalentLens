-- face_unrecognized: a person is in frame but the face landmarker cannot read
-- the face (covered by a hand, turned away, backlit). Info only: it is not
-- the candidate leaving, which stays face_missing.
-- Idempotent: drops whatever CHECK guards proctoring_events.type and re-adds it.
-- run-migrations.sh already wraps each file in one transaction.

DO $$
DECLARE r record;
BEGIN
  FOR r IN
    SELECT c.conname
    FROM pg_constraint c
    JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = ANY (c.conkey)
    WHERE c.contype = 'c'
      AND c.conrelid = 'proctoring_events'::regclass
      AND a.attname = 'type'
  LOOP
    EXECUTE format('ALTER TABLE proctoring_events DROP CONSTRAINT IF EXISTS %I', r.conname);
  END LOOP;
END $$;

ALTER TABLE proctoring_events
  ADD CONSTRAINT proctoring_events_type_check CHECK (type IN (
    'face_missing', 'face_unrecognized', 'multiple_faces', 'looking_away', 'low_light',
    'tab_hidden', 'window_blur', 'fullscreen_exit',
    'mic_muted', 'mic_ended', 'camera_ended', 'screen_ended',
    'copy_paste', 'low_input_level', 'second_voice', 'capture_flag'
  ));
