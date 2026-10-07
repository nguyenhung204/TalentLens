/**
 * Shared mail rendering and deduplication utilities.
 *
 * Requirements:
 *  1. "Mail text luôn ở center format chỉn chu": Mail text is always centered, polished, and readable.
 *  2. "Cái link gửi vào buổi interview luôn luôn phải ở trong mail và hiển thị dưới dạng nút bấm, không phải link raw":
 *     The interview link is ALWAYS rendered as an interactive button (CTA), NEVER as raw text or a raw URL.
 *  3. "Tôi thấy nó bị trùng": Deduplication ensures EXACTLY ONE button per email:
 *     - If the design template already contains a CTA button with {{interview_url}},
 *       any raw {{interview_url}} and accompanying prompt sentences are stripped from the body.
 *     - If the design template does not have {{interview_url}} (or in fallback preview),
 *       {{interview_url}} in the body is rendered as a centered button (or appended if missing).
 */

export const KNOWN_PLACEHOLDERS = new Set([
  '{{content_body}}',
  '{{interview_url}}',
  '{{candidate_name}}',
  '{{campaign_title}}',
  '{{organization_name}}',
  '{{recruiter_name}}',
  '{{expires_at}}',
]);

/** Normalize all line break variants into standard \n */
export function normalizeBreaks(value: string): string {
  if (!value) return '';
  return value
    .replaceAll('\\\\n', '\n')
    .replaceAll('\\n', '\n')
    .replaceAll('/n', '\n')
    .replaceAll('\r\n', '\n')
    .replaceAll('\r', '\n');
}

/** Basic HTML escaping for safe injection into templates */
export function escapeHtml(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

/** Generates an email-safe, bulletproof HTML button table */
export function buildHtmlButton(
  url = '{{interview_url}}',
  label = 'Tham gia phỏng vấn',
): string {
  return `
<table border="0" cellpadding="0" cellspacing="0" role="presentation" style="margin: 28px auto; text-align: center;">
  <tr>
    <td align="center" style="border-radius: 8px; background: #0d9488; box-shadow: 0 2px 4px rgba(13, 148, 136, 0.25);">
      <a href="${url}" target="_blank" style="display: inline-block; padding: 13px 32px; font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif; font-size: 15px; font-weight: 600; color: #ffffff; text-decoration: none; border-radius: 8px; letter-spacing: 0.2px;">
        ${escapeHtml(label)}
      </a>
    </td>
  </tr>
</table>`.trim();
}

/**
 * Strips raw {{interview_url}} (or actual link) and any redundant prompt lines
 * (e.g. "Nhấn vào link bên dưới...", "Please click the button below...") from body.
 */
export function stripDuplicateInterviewPrompt(bodyText: string): string {
  const lines = normalizeBreaks(bodyText).split('\n');
  const result: string[] = [];

  const isPromptLine = (l: string) => {
    const trimmed = l.trim();
    if (!trimmed) return false;
    return /(link|nút|bấm|click|truy cập|bắt đầu|tham gia|phỏng vấn|interview|below|dưới|here)/i.test(trimmed);
  };

  const isUrlLine = (l: string) =>
    /\{\{interview_url\}\}|https?:\/\/[^\s]+/i.test(l);

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];

    if (isUrlLine(line)) {
      // Pop trailing empty lines before the URL
      while (result.length > 0 && !result[result.length - 1].trim()) {
        result.pop();
      }
      // If the preceding line was an intro prompt, pop it too
      if (result.length > 0 && isPromptLine(result[result.length - 1])) {
        result.pop();
      }
      continue;
    }

    result.push(line);
  }

  return result.join('\n').replace(/\n{3,}/g, '\n\n').trim();
}

/**
 * Formats body text into centered HTML paragraphs.
 */
export function formatMailBodyHtml(bodyText: string): string {
  const normalized = normalizeBreaks(bodyText).trim();
  if (!normalized) return '';

  const paragraphs = normalized.split(/\n\n+/);
  const formattedParas = paragraphs.map((para) => {
    // If paragraph contains HTML table/button, keep as-is
    if (para.includes('<table') || para.includes('role="presentation"')) {
      return para;
    }
    const escaped = escapeHtml(para).replaceAll('\n', '<br />');
    return `<p style="margin: 0 0 16px; text-align: center; line-height: 1.7; font-size: 15px; color: inherit;">${escaped}</p>`;
  });

  return `<div style="text-align: center; margin: 0 auto; max-width: 580px; line-height: 1.7; font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif;">${formattedParas.join('')}</div>`;
}

export interface MailTemplateVariables {
  candidate_name?: string;
  campaign_title?: string;
  organization_name?: string;
  recruiter_name?: string;
  interview_url?: string;
  expires_at?: string;
  language?: 'vi' | 'en';
}

const DEFAULT_VARIABLES: Required<MailTemplateVariables> = {
  candidate_name: 'Alex Morgan',
  campaign_title: 'Backend Engineer',
  organization_name: 'TalentLens',
  recruiter_name: 'TalentLens Recruitment',
  interview_url: '#',
  expires_at: '2026-09-11',
  language: 'vi',
};

/**
 * Renders a full email HTML string with design, deduplication, and centered formatting.
 */
export function renderFullMailHtml(
  designHtml: string | null | undefined,
  bodyText: string,
  variables: MailTemplateVariables = {},
): string {
  const vars = { ...DEFAULT_VARIABLES, ...variables };
  const buttonLabel = vars.language === 'en' ? 'Start Interview' : 'Tham gia phỏng vấn';

  let rawDesign = (designHtml || '').trim();

  // If there is no design template, wrap in a clean centered default template
  if (!rawDesign) {
    rawDesign = `<!doctype html>
<html>
  <head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1.0"></head>
  <body style="margin:0;padding:32px 16px;background-color:#f8fafc;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;color:#1e293b;">
    <table border="0" cellpadding="0" cellspacing="0" width="100%" style="max-width:600px;margin:0 auto;background:#ffffff;border-radius:12px;overflow:hidden;box-shadow:0 1px 3px rgba(0,0,0,0.08);border:1px solid #e2e8f0;">
      <tr>
        <td style="padding:32px 40px;text-align:center;">
          {{content_body}}
          <p style="margin:28px 0 0;font-size:12px;color:#94a3b8;text-align:center;border-top:1px solid #f1f5f9;padding-top:16px;">
            {{organization_name}} · TalentLens AI Interview Platform
          </p>
        </td>
      </tr>
    </table>
  </body>
</html>`;
  }

  // Check if outer design already features a CTA button linking to {{interview_url}}
  const designHasButton = rawDesign.includes('{{interview_url}}');

  let processedBody = bodyText;

  if (designHasButton) {
    // Outer design already has the CTA button:
    // Strip duplicate prompt and duplicate link from body text
    processedBody = stripDuplicateInterviewPrompt(processedBody);
  } else {
    // Outer design does NOT have a CTA button:
    // The link MUST be present and displayed as a BUTTON, never raw text!
    const buttonHtml = buildHtmlButton('{{interview_url}}', buttonLabel);

    if (processedBody.includes('{{interview_url}}')) {
      // Replace raw {{interview_url}} with the centered button
      processedBody = processedBody.replace('{{interview_url}}', `\n\n${buttonHtml}\n\n`);
    } else {
      // Append the button at the end
      processedBody = `${processedBody.trim()}\n\n${buttonHtml}`;
    }
  }

  // Format the body paragraphs with centered styles
  const formattedBodyHtml = formatMailBodyHtml(processedBody);

  // Substitute {{content_body}} and all standard variables
  let finalHtml = rawDesign.replaceAll('{{content_body}}', formattedBodyHtml);

  finalHtml = finalHtml
    .replaceAll('{{candidate_name}}', escapeHtml(vars.candidate_name))
    .replaceAll('{{campaign_title}}', escapeHtml(vars.campaign_title))
    .replaceAll('{{organization_name}}', escapeHtml(vars.organization_name))
    .replaceAll('{{recruiter_name}}', escapeHtml(vars.recruiter_name))
    .replaceAll('{{interview_url}}', vars.interview_url)
    .replaceAll('{{expires_at}}', escapeHtml(vars.expires_at));

  // Strip any unrecognized {{...}} placeholder
  finalHtml = finalHtml.replaceAll(/\{\{[a-z_]+\}\}/g, '');

  return finalHtml;
}
