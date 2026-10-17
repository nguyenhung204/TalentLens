-- Put the interview call-to-action before the sign-off in system templates.
--
-- 34-mail-template-body-fixes.sql appended "Start your interview here:\n
-- {{interview_url}}" to the END of each system body, i.e. after
-- "Best regards,\n{{recruiter_name}}".  The renderer turns that line into the
-- CTA button, so every invitation showed the button below the signature.
-- This moves the CTA paragraph in front of the sign-off paragraph.
--
-- Only bodies whose tail is exactly "<sign-off>,\n{{recruiter_name}}\n\n<CTA
-- prompt>:\n{{interview_url}}" change; after the swap the pattern no longer
-- matches, so re-running is a no-op.  Campaign/organisation template
-- snapshots are left alone.

UPDATE system_mail_templates
SET content_snapshot = jsonb_set(
  content_snapshot,
  '{body}',
  to_jsonb(regexp_replace(
    content_snapshot->>'body',
    E'\\n\\n([^\\n]+,\\n\\{\\{recruiter_name\\}\\})\\n\\n((Start your interview here|Bắt đầu phỏng vấn tại đây):\\n\\{\\{interview_url\\}\\})$',
    E'\n\n\\2\n\n\\1'
  ))
)
WHERE content_snapshot->>'body' ~ E'\\n\\n[^\\n]+,\\n\\{\\{recruiter_name\\}\\}\\n\\n(Start your interview here|Bắt đầu phỏng vấn tại đây):\\n\\{\\{interview_url\\}\\}$';
