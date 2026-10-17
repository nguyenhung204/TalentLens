-- Mail template body fixes for the system templates seeded by
-- 28-mail-authoring.sql.  These statements were previously bundled into
-- 29-development-demo-data.sql, which is now demo-only (docker/seed/).  They
-- apply to every environment; each UPDATE is guarded, so databases that
-- already ran 29 see no change.

-- Fix literal \n in body text (from old seed data)
UPDATE system_mail_templates
SET content_snapshot = jsonb_set(
  content_snapshot,
  '{body}',
  to_jsonb(replace(content_snapshot->>'body', E'\\n', E'\n'))
)
WHERE content_snapshot->>'body' LIKE '%\\n%';

-- Ensure all template bodies contain {{interview_url}} so the link is in the email text
UPDATE system_mail_templates
SET content_snapshot = jsonb_set(
  content_snapshot,
  '{body}',
  to_jsonb(content_snapshot->>'body' || E'\n\nStart your interview here:\n{{interview_url}}')
)
WHERE language = 'en'
  AND content_snapshot->>'body' NOT LIKE '%interview_url%';

UPDATE system_mail_templates
SET content_snapshot = jsonb_set(
  content_snapshot,
  '{body}',
  to_jsonb(content_snapshot->>'body' || E'\n\nBắt đầu phỏng vấn tại đây:\n{{interview_url}}')
)
WHERE language = 'vi'
  AND content_snapshot->>'body' NOT LIKE '%interview_url%';

-- Ensure {{organization_name}} is present in EN templates missing it
UPDATE system_mail_templates
SET content_snapshot = jsonb_set(
  content_snapshot,
  '{body}',
  to_jsonb(replace(
    content_snapshot->>'body',
    'We would be delighted to invite you to interview for {{campaign_title}}.',
    'We would be delighted to invite you to interview for the {{campaign_title}} position at {{organization_name}}.'
  ))
)
WHERE language = 'en'
  AND content_snapshot->>'body' NOT LIKE '%organization_name%';
