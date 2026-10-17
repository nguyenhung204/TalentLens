-- Demo accounts for local/dev environments — applied ONLY when SEED_DEMO_DATA=true
-- (docker/run-migrations.sh). The passwords below are public: never enable
-- demo seeding on a reachable deployment.
-- HR:    hr@example.com    / Hr@123456     (roles: recruiter,  org role: hr)
-- Admin: admin@example.com / Admin@123456  (roles: admin, recruiter, org role: owner)
-- Idempotent: safe to re-run on every `compose up`.

CREATE EXTENSION IF NOT EXISTS pgcrypto;

DO $$
DECLARE
  v_org_id UUID;
  v_hr_id UUID;
  v_admin_id UUID;
BEGIN
  -- Demo organization (looked up by slug so re-runs on a database that already
  -- holds other organizations always attach to the same demo org).
  SELECT id INTO v_org_id FROM organizations WHERE slug = 'example-corp';
  IF v_org_id IS NULL THEN
    INSERT INTO organizations (name, slug, email_domain)
    VALUES ('Example Corp', 'example-corp', 'example.com')
    RETURNING id INTO v_org_id;
  END IF;

  -- HR user
  SELECT id INTO v_hr_id FROM users WHERE email = 'hr@example.com';
  IF v_hr_id IS NULL THEN
    INSERT INTO users (email, password_hash, roles)
    VALUES ('hr@example.com', crypt('Hr@123456', gen_salt('bf', 10)), ARRAY['recruiter'])
    RETURNING id INTO v_hr_id;
  END IF;

  -- Admin user. init-db/07-system-template-owner.sql creates admin@example.com
  -- as a role-less placeholder with a random password; promote only that
  -- placeholder (an admin whose roles were set up by hand is left untouched).
  SELECT id INTO v_admin_id FROM users WHERE email = 'admin@example.com';
  IF v_admin_id IS NULL THEN
    INSERT INTO users (email, password_hash, roles)
    VALUES ('admin@example.com', crypt('Admin@123456', gen_salt('bf', 10)), ARRAY['admin', 'recruiter'])
    RETURNING id INTO v_admin_id;
  ELSE
    UPDATE users
    SET password_hash = crypt('Admin@123456', gen_salt('bf', 10)),
        roles = ARRAY['admin', 'recruiter'],
        updated_at = NOW()
    WHERE id = v_admin_id
      AND roles = ARRAY[]::TEXT[];
  END IF;

  -- Profiles
  INSERT INTO profiles (user_id, full_name)
  VALUES (v_hr_id, 'HR Example')
  ON CONFLICT (user_id) DO NOTHING;

  INSERT INTO profiles (user_id, full_name)
  VALUES (v_admin_id, 'Admin Example')
  ON CONFLICT (user_id) DO NOTHING;

  -- Organization membership
  INSERT INTO organization_members (org_id, user_id, role)
  VALUES (v_org_id, v_hr_id, 'hr')
  ON CONFLICT (org_id, user_id) DO NOTHING;

  INSERT INTO organization_members (org_id, user_id, role)
  VALUES (v_org_id, v_admin_id, 'owner')
  ON CONFLICT (org_id, user_id) DO NOTHING;

  RAISE NOTICE 'Seed accounts ready: hr@example.com, admin@example.com (org: Example Corp)';
END $$;
