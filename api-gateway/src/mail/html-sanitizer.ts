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
  const safe = untilStable(html, (current) =>
    stripUnknownPlaceholders(stripDangerousMarkup(current)),
  );
  // search() ignores lastIndex, unlike test() on a /g regex shared across calls.
  if (safe.search(EXTERNAL_RESOURCE) !== -1) {
    throw new BadRequestException('External mail resources are not allowed');
  }
  if (!safe.includes('{{content_body}}')) {
    throw new BadRequestException('Mail design must include {{content_body}}');
  }
  return safe;
}

/**
 * Every removal can splice a new match together (`<scr<script>ipt>`,
 * `<scr{{x}}ipt>`, an event attribute split around another), so the passes
 * repeat until a full round changes nothing. Each round only shrinks the
 * string, so this terminates.
 */
function untilStable(html: string, pass: (value: string) => string): string {
  let previous: string;
  let current = html;
  do {
    previous = current;
    current = pass(current);
  } while (current !== previous);
  return current;
}

function stripDangerousMarkup(html: string): string {
  return html
    .replace(FORBIDDEN_ELEMENTS, '')
    .replace(EVENT_ATTRIBUTE, '')
    .replace(DANGEROUS_URL, '');
}

/**
 * Runs after tag removal so a placeholder split by markup
 * (`{{constr<script>uctor}}`) is judged in its final form. Only the
 * whitelisted set is meaningful at render time; anything AI invented is
 * dropped.
 */
function stripUnknownPlaceholders(html: string): string {
  return html.replaceAll(/\{\{[a-z_]+\}\}/g, (match) =>
    KNOWN_TEMPLATE_VARS.has(match) ? match : '',
  );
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
