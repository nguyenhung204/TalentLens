-- Unified Mail bounded context.  This replaces the former mutable
-- template/preset/composition model in the development schema.

ALTER TABLE email_deliveries
  ADD COLUMN IF NOT EXISTS html_body TEXT;

CREATE TABLE IF NOT EXISTS mail_designs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name VARCHAR(255) NOT NULL,
  language VARCHAR(10) NOT NULL CHECK (language IN ('en', 'vi')),
  created_by UUID REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS mail_design_versions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  design_id UUID NOT NULL REFERENCES mail_designs(id) ON DELETE CASCADE,
  version_number INTEGER NOT NULL CHECK (version_number > 0),
  html TEXT NOT NULL,
  style VARCHAR(50) NOT NULL,
  status VARCHAR(16) NOT NULL DEFAULT 'DRAFT' CHECK (status IN ('DRAFT', 'RELEASED')),
  created_by UUID REFERENCES users(id) ON DELETE SET NULL,
  released_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (design_id, version_number)
);
CREATE INDEX IF NOT EXISTS idx_mail_design_versions_released
  ON mail_design_versions(status, released_at DESC) WHERE status = 'RELEASED';

-- System Template is a published pair of an immutable design version and a
-- content snapshot.  There is intentionally no update path.
CREATE TABLE IF NOT EXISTS system_mail_templates (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name VARCHAR(255) NOT NULL,
  language VARCHAR(10) NOT NULL CHECK (language IN ('en', 'vi')),
  design_version_id UUID NOT NULL REFERENCES mail_design_versions(id) ON DELETE RESTRICT,
  content_snapshot JSONB NOT NULL,
  created_by UUID REFERENCES users(id) ON DELETE SET NULL,
  released_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (name, language)
);
CREATE INDEX IF NOT EXISTS idx_system_mail_templates_language
  ON system_mail_templates(language, released_at DESC);

CREATE TABLE IF NOT EXISTS organization_mail_designs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  name VARCHAR(255) NOT NULL,
  language VARCHAR(10) NOT NULL CHECK (language IN ('en', 'vi')),
  source VARCHAR(20) NOT NULL CHECK (source IN ('AI_GENERATED', 'CUSTOM')),
  html TEXT NOT NULL,
  style VARCHAR(50) NOT NULL,
  created_by UUID REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_organization_mail_designs_scope
  ON organization_mail_designs(organization_id, created_at DESC);

CREATE TABLE IF NOT EXISTS mail_custom_templates (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  name VARCHAR(255) NOT NULL,
  language VARCHAR(10) NOT NULL CHECK (language IN ('en', 'vi')),
  design_html_snapshot TEXT NOT NULL,
  content_snapshot JSONB NOT NULL,
  source_design_version_id UUID REFERENCES mail_design_versions(id) ON DELETE SET NULL,
  source_organization_design_id UUID REFERENCES organization_mail_designs(id) ON DELETE SET NULL,
  created_by UUID REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_mail_custom_templates_scope
  ON mail_custom_templates(organization_id, updated_at DESC);

-- This is the only campaign-facing mail source.  Its render inputs are full
-- snapshots, therefore a later design/template update cannot change history.
CREATE TABLE IF NOT EXISTS campaign_mails (
  campaign_id UUID PRIMARY KEY REFERENCES campaigns(id) ON DELETE CASCADE,
  organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  design_html_snapshot TEXT NOT NULL,
  content_snapshot JSONB NOT NULL,
  source_design_version_id UUID REFERENCES mail_design_versions(id) ON DELETE SET NULL,
  source_organization_design_id UUID REFERENCES organization_mail_designs(id) ON DELETE SET NULL,
  source_custom_template_id UUID REFERENCES mail_custom_templates(id) ON DELETE SET NULL,
  attached_by UUID REFERENCES users(id) ON DELETE SET NULL,
  attached_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Development seed: the platform admin owns three polished released templates.
DO $$
DECLARE
  admin_id UUID;
  design_id UUID;
  version_id UUID;
  seed RECORD;
BEGIN
  SELECT id INTO admin_id FROM users WHERE email = 'admin@example.com';
  IF admin_id IS NULL THEN
    RAISE EXCEPTION 'admin@example.com must be seeded before mail templates';
  END IF;

  FOR seed IN
    SELECT * FROM (VALUES
      ('Interview Invitation', 'en', 'professional',
       '<!doctype html><html><body style="margin:0;background:#f4f7fb;font-family:Arial,sans-serif;color:#17202a"><main style="max-width:640px;margin:32px auto;background:#ffffff;border-radius:16px;overflow:hidden"><header style="padding:30px 36px;background:#123b5d;color:white"><p style="margin:0;font-size:13px;letter-spacing:1px">TALENTLENS</p><h1 style="margin:12px 0 0;font-size:28px">{{campaign_title}}</h1></header><section style="padding:34px 36px;line-height:1.65"><div>{{content_body}}</div><p style="margin-top:28px"><a href="{{interview_url}}" style="display:inline-block;background:#0b6e99;color:#fff;padding:12px 20px;border-radius:8px;text-decoration:none">Start interview</a></p><p style="font-size:12px;color:#64748b">This invitation expires on {{expires_at}}.</p></section></main></body></html>',
       'Interview invitation for {{campaign_title}}',
       'Hello {{candidate_name}},\n\nWe would like to invite you to interview for {{campaign_title}} at {{organization_name}}.\n\nBest regards,\n{{recruiter_name}}'),
      ('Interview Invitation', 'vi', 'modern',
       '<!doctype html><html><body style="margin:0;background:#f6f7fb;font-family:Arial,sans-serif;color:#17202a"><main style="max-width:640px;margin:32px auto;background:#fff"><header style="padding:36px;background:linear-gradient(135deg,#312e81,#7c3aed);color:#fff"><p style="margin:0;font-size:13px;letter-spacing:1px">TALENTLENS</p><h1 style="margin:12px 0 0;font-size:28px">{{campaign_title}}</h1></header><section style="padding:36px;line-height:1.7"><div>{{content_body}}</div><p style="margin-top:28px"><a href="{{interview_url}}" style="display:inline-block;background:#6d28d9;color:#fff;padding:12px 20px;border-radius:8px;text-decoration:none">Bắt đầu phỏng vấn</a></p><p style="font-size:12px;color:#64748b">Liên kết hết hạn vào {{expires_at}}.</p></section></main></body></html>',
       'Thư mời phỏng vấn cho vị trí {{campaign_title}}',
       'Chào {{candidate_name}},\n\n{{organization_name}} trân trọng mời bạn tham gia phỏng vấn cho vị trí {{campaign_title}}.\n\nTrân trọng,\n{{recruiter_name}}'),
      ('Warm Interview Invitation', 'en', 'warm',
       '<!doctype html><html><body style="margin:0;background:#fff8f1;font-family:Georgia,serif;color:#3f2d20"><main style="max-width:640px;margin:32px auto;padding:42px;background:#fffdf9;border:1px solid #fde7d2"><p style="margin:0;color:#b45309;font-size:13px;letter-spacing:1px">YOUR NEXT STEP</p><h1 style="margin:12px 0 24px;font-size:31px">{{campaign_title}}</h1><div style="line-height:1.75">{{content_body}}</div><p style="margin-top:30px"><a href="{{interview_url}}" style="display:inline-block;background:#c2410c;color:#fff;padding:12px 20px;border-radius:999px;text-decoration:none">Begin your interview</a></p><p style="font-size:12px;color:#8b6b55">Available until {{expires_at}}.</p></main></body></html>',
       'A warm invitation from {{organization_name}}',
       'Hello {{candidate_name}},\n\nThank you for your interest. We would be delighted to invite you to interview for {{campaign_title}}.\n\nWarmly,\n{{recruiter_name}}')
    ) AS t(name, language, style, html, subject, body)
  LOOP
    IF EXISTS (
      SELECT 1 FROM system_mail_templates
      WHERE name = seed.name AND language = seed.language
    ) THEN
      CONTINUE;
    END IF;
    INSERT INTO mail_designs (name, language, created_by)
    VALUES (seed.name, seed.language, admin_id) RETURNING id INTO design_id;
    INSERT INTO mail_design_versions (design_id, version_number, html, style, status, created_by, released_at)
    VALUES (design_id, 1, seed.html, seed.style, 'RELEASED', admin_id, NOW()) RETURNING id INTO version_id;
    INSERT INTO system_mail_templates (name, language, design_version_id, content_snapshot, created_by)
    VALUES (seed.name, seed.language, version_id,
      jsonb_build_object('subject', seed.subject, 'body', seed.body, 'language', seed.language), admin_id);
  END LOOP;
END $$;
