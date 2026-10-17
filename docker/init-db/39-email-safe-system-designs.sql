-- Email-safe system mail designs (round 2, task M).
--
-- The three designs seeded by 28-mail-authoring.sql used <main>/<section>,
-- margin:auto centring that Outlook ignores, an <a>-padding button, a gradient
-- header without a solid fallback and Georgia (breaks Vietnamese diacritics).
-- Each is replaced by the shared layout from
-- api-gateway/src/mail/render/email-layout.ts (buildDesignShell); only the
-- colours differ.  The CTA, fallback link and expiry line are no longer part
-- of the design: the renderer adds them, localised.
--
-- Released versions stay immutable: a new RELEASED version is added and the
-- system template is re-pointed.  Only a system template whose current design
-- version is still the untouched 28 seed (md5 match) is changed, so designs an
-- admin edited, organisation designs and every campaign/custom snapshot are
-- left alone.  Re-running is a no-op because the md5 no longer matches.
-- Kept in sync with the code by api-gateway/src/mail/render/email-layout.spec.ts.

DO $$
DECLARE
  seed RECORD;
  target RECORD;
  new_version_id UUID;
BEGIN
  FOR seed IN
    SELECT * FROM (VALUES
    ('professional', 'c8520229752ffcb7eb83bd694d1437e8',
     '<!doctype html><html><head></head><body style="margin:0;padding:0;background-color:#f4f7fb;"><table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" bgcolor="#f4f7fb" style="width:100%;background-color:#f4f7fb;"><tr><td align="center" style="padding:24px 8px;"><table role="presentation" width="600" cellpadding="0" cellspacing="0" border="0" bgcolor="#ffffff" style="width:100%;max-width:600px;background-color:#ffffff;border:1px solid #dbe3ec;border-radius:12px;"><tr><td bgcolor="#123b5d" align="left" style="padding:28px 24px;background-color:#123b5d;border-radius:12px 12px 0 0;text-align:left;font-family:-apple-system,BlinkMacSystemFont,''Segoe UI'',Roboto,Helvetica,Arial,sans-serif;"><p style="margin:0;font-size:12px;line-height:1.5;letter-spacing:1px;font-weight:600;color:#bfdbfe;">TALENTLENS</p><h1 style="margin:8px 0 0;font-size:24px;line-height:1.3;font-weight:700;color:#ffffff;">{{heading}}</h1></td></tr><tr><td align="left" data-accent="#0b6e99" data-muted="#64748b" style="padding:32px 24px 8px;text-align:left;font-family:-apple-system,BlinkMacSystemFont,''Segoe UI'',Roboto,Helvetica,Arial,sans-serif;font-size:16px;line-height:1.6;color:#17202a;">{{content_body}}</td></tr><tr><td align="left" style="padding:16px 24px 24px;border-top:1px solid #dbe3ec;text-align:left;font-family:-apple-system,BlinkMacSystemFont,''Segoe UI'',Roboto,Helvetica,Arial,sans-serif;font-size:12px;line-height:1.5;color:#64748b;">{{footer}}</td></tr></table></td></tr></table></body></html>'),
    ('modern', 'f54773f6d06c1007078cea2265f4827f',
     '<!doctype html><html><head></head><body style="margin:0;padding:0;background-color:#f6f7fb;"><table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" bgcolor="#f6f7fb" style="width:100%;background-color:#f6f7fb;"><tr><td align="center" style="padding:24px 8px;"><table role="presentation" width="600" cellpadding="0" cellspacing="0" border="0" bgcolor="#ffffff" style="width:100%;max-width:600px;background-color:#ffffff;border:1px solid #e4e2f5;border-radius:12px;"><tr><td bgcolor="#4c1d95" align="left" style="padding:28px 24px;background-color:#4c1d95;background-image:linear-gradient(135deg,#312e81,#7c3aed);border-radius:12px 12px 0 0;text-align:left;font-family:-apple-system,BlinkMacSystemFont,''Segoe UI'',Roboto,Helvetica,Arial,sans-serif;"><p style="margin:0;font-size:12px;line-height:1.5;letter-spacing:1px;font-weight:600;color:#ddd6fe;">TALENTLENS</p><h1 style="margin:8px 0 0;font-size:24px;line-height:1.3;font-weight:700;color:#ffffff;">{{heading}}</h1></td></tr><tr><td align="left" data-accent="#6d28d9" data-muted="#64748b" style="padding:32px 24px 8px;text-align:left;font-family:-apple-system,BlinkMacSystemFont,''Segoe UI'',Roboto,Helvetica,Arial,sans-serif;font-size:16px;line-height:1.6;color:#17202a;">{{content_body}}</td></tr><tr><td align="left" style="padding:16px 24px 24px;border-top:1px solid #e4e2f5;text-align:left;font-family:-apple-system,BlinkMacSystemFont,''Segoe UI'',Roboto,Helvetica,Arial,sans-serif;font-size:12px;line-height:1.5;color:#64748b;">{{footer}}</td></tr></table></td></tr></table></body></html>'),
    ('warm', '9b05f83afdb44e43eca218fdf2a57ff5',
     '<!doctype html><html><head></head><body style="margin:0;padding:0;background-color:#fff8f1;"><table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" bgcolor="#fff8f1" style="width:100%;background-color:#fff8f1;"><tr><td align="center" style="padding:24px 8px;"><table role="presentation" width="600" cellpadding="0" cellspacing="0" border="0" bgcolor="#fffdf9" style="width:100%;max-width:600px;background-color:#fffdf9;border:1px solid #fde7d2;border-radius:12px;"><tr><td bgcolor="#fff1e2" align="left" style="padding:28px 24px;background-color:#fff1e2;border-radius:12px 12px 0 0;text-align:left;font-family:-apple-system,BlinkMacSystemFont,''Segoe UI'',Roboto,Helvetica,Arial,sans-serif;"><p style="margin:0;font-size:12px;line-height:1.5;letter-spacing:1px;font-weight:600;color:#b45309;">TALENTLENS</p><h1 style="margin:8px 0 0;font-size:24px;line-height:1.3;font-weight:700;color:#3f2d20;">{{heading}}</h1></td></tr><tr><td align="left" data-accent="#c2410c" data-muted="#8b6b55" style="padding:32px 24px 8px;text-align:left;font-family:-apple-system,BlinkMacSystemFont,''Segoe UI'',Roboto,Helvetica,Arial,sans-serif;font-size:16px;line-height:1.6;color:#3f2d20;">{{content_body}}</td></tr><tr><td align="left" style="padding:16px 24px 24px;border-top:1px solid #fde7d2;text-align:left;font-family:-apple-system,BlinkMacSystemFont,''Segoe UI'',Roboto,Helvetica,Arial,sans-serif;font-size:12px;line-height:1.5;color:#8b6b55;">{{footer}}</td></tr></table></td></tr></table></body></html>')
    ) AS t(style, old_md5, html)
  LOOP
    FOR target IN
      SELECT smt.id AS template_id, v.design_id, v.created_by
      FROM system_mail_templates smt
      JOIN mail_design_versions v ON v.id = smt.design_version_id
      WHERE v.style = seed.style AND md5(v.html) = seed.old_md5
    LOOP
      INSERT INTO mail_design_versions (design_id, version_number, html, style, status, created_by, released_at)
      VALUES (
        target.design_id,
        (SELECT COALESCE(MAX(version_number), 0) + 1 FROM mail_design_versions WHERE design_id = target.design_id),
        seed.html, seed.style, 'RELEASED', target.created_by, NOW()
      )
      RETURNING id INTO new_version_id;
      UPDATE system_mail_templates SET design_version_id = new_version_id
      WHERE id = target.template_id;
    END LOOP;
  END LOOP;
END $$;
