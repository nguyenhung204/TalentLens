import { BadRequestException } from '@nestjs/common';

const MAX_HTML_LENGTH = 100_000;
const FORBIDDEN_ELEMENTS =
  /<\/?(?:script|iframe|object|embed|base|form|meta|link)\b[^>]*>/gi;
const EVENT_ATTRIBUTE = /\s+on[a-z]+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi;
const DANGEROUS_URL =
  /\s+(?:href|src|action)\s*=\s*(?:"\s*(?:javascript|data):[^"]*"|'\s*(?:javascript|data):[^']*'|\s*(?:javascript|data):[^\s>]*)/gi;
const EXTERNAL_RESOURCE =
  /(?:@import|\b(?:href|src|action)\s*=|\burl\s*\()\s*["']?\s*(?:https?:|\/\/)/gi;

const KNOWN_TEMPLATE_VARS = new Set([
  '{{content_body}}',
  '{{interview_url}}',
  '{{candidate_name}}',
  '{{campaign_title}}',
  '{{organization_name}}',
  '{{recruiter_name}}',
  '{{expires_at}}',
  // Layout slots used by the shared email shell (render/email-layout.ts).
  '{{heading}}',
  '{{footer}}',
]);

/**
 * Email markup is intentionally a constrained document, not arbitrary web
 * content.  This lightweight allow-by-denial boundary is shared by admin and
 * AI-created designs; previews are additionally sandboxed by the browser.
 */
export function sanitizeMailDesignHtml(value: string): string {
  const html = value.trim();
  if (!html || html.length > MAX_HTML_LENGTH) {
    throw new BadRequestException('Mail design HTML is empty or too large');
  }
  // Strip any unknown {{...}} placeholders AI may have invented — only the
  // whitelisted set is meaningful at render time.
  const stripped = html.replaceAll(/\{\{[a-z_]+\}\}/g, (match) =>
    KNOWN_TEMPLATE_VARS.has(match) ? match : '',
  );
  const safe = stripped
    .replace(FORBIDDEN_ELEMENTS, '')
    .replace(EVENT_ATTRIBUTE, '')
    .replace(DANGEROUS_URL, '');
  if (EXTERNAL_RESOURCE.test(safe)) {
    throw new BadRequestException('External mail resources are not allowed');
  }
  if (!safe.includes('{{content_body}}')) {
    throw new BadRequestException('Mail design must include {{content_body}}');
  }
  return safe;
}

export function validateMailText(
  value: string,
  field: string,
  maxLength: number,
): string {
  const text = value.trim();
  if (!text || text.length > maxLength) {
    throw new BadRequestException(
      `${field} is required and must be at most ${maxLength} characters`,
    );
  }
  return text;
}
