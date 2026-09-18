-- Rename system mail templates to use topic-based English names (no role labels).
-- Old names used role descriptors ("Professional", "Warm candidate", tiếng Việt).
-- New names use topic-based English labels consistent across all languages.
-- The UNIQUE constraint is on (name, language) so renames must avoid conflicts.

-- Step 1: rename 'Professional interview invitation' (en) → 'Interview Invitation'
-- Guard: only rename if the old name exists AND the new name doesn't already exist for same language.
UPDATE system_mail_templates
SET name = 'Interview Invitation'
WHERE name = 'Professional interview invitation'
  AND language = 'en'
  AND NOT EXISTS (
    SELECT 1 FROM system_mail_templates
    WHERE name = 'Interview Invitation' AND language = 'en'
  );

-- Keep mail_designs in sync (design name shown in admin panel)
UPDATE mail_designs d
SET name = 'Interview Invitation'
WHERE d.name = 'Professional interview invitation'
  AND d.language = 'en'
  AND NOT EXISTS (
    SELECT 1 FROM mail_designs WHERE name = 'Interview Invitation' AND language = 'en'
  );

-- Step 2: rename 'Lời mời phỏng vấn hiện đại' (vi) → 'Interview Invitation'
UPDATE system_mail_templates
SET name = 'Interview Invitation'
WHERE name = 'Lời mời phỏng vấn hiện đại'
  AND language = 'vi'
  AND NOT EXISTS (
    SELECT 1 FROM system_mail_templates
    WHERE name = 'Interview Invitation' AND language = 'vi'
  );

UPDATE mail_designs d
SET name = 'Interview Invitation'
WHERE d.name = 'Lời mời phỏng vấn hiện đại'
  AND d.language = 'vi'
  AND NOT EXISTS (
    SELECT 1 FROM mail_designs WHERE name = 'Interview Invitation' AND language = 'vi'
  );

-- Step 3: rename 'Warm candidate invitation' (en) → 'Warm Interview Invitation'
UPDATE system_mail_templates
SET name = 'Warm Interview Invitation'
WHERE name = 'Warm candidate invitation'
  AND language = 'en'
  AND NOT EXISTS (
    SELECT 1 FROM system_mail_templates
    WHERE name = 'Warm Interview Invitation' AND language = 'en'
  );

UPDATE mail_designs d
SET name = 'Warm Interview Invitation'
WHERE d.name = 'Warm candidate invitation'
  AND d.language = 'en'
  AND NOT EXISTS (
    SELECT 1 FROM mail_designs WHERE name = 'Warm Interview Invitation' AND language = 'en'
  );
