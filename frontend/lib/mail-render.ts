/**
 * Mail preview client.
 *
 * The frontend deliberately holds no copy of the email layout: every preview
 * is rendered by the gateway (POST /mail/preview) with the same code that
 * produces the message sent to candidates, so what HR sees is what is sent.
 */
import { apiJson } from '@/lib/api-client';

export type MailPreviewLanguage = 'vi' | 'en';

export interface MailPreviewRequest {
  subject?: string;
  body?: string;
  designHtml?: string | null;
  language?: MailPreviewLanguage;
  /** Use a real invite's organisation, recruiter, link and expiry. */
  inviteId?: string;
}

export interface MailPreviewResult {
  subject: string;
  html: string;
  text: string;
}

/**
 * Line breaks as typed or stored: CRLF/CR → LF and legacy literal "\n"
 * sequences from old seeds.  "/n" is left alone — it is part of URLs.
 */
export function normalizeBreaks(value: string): string {
  if (!value) return '';
  return value
    .replaceAll('\\n', '\n')
    .replaceAll('\r\n', '\n')
    .replaceAll('\r', '\n');
}

/** Basic HTML escaping (editor text → editor HTML). */
export function escapeHtml(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

export function toPreviewPayload(request: MailPreviewRequest) {
  return {
    subject: request.subject?.trim() || undefined,
    body: request.body ? normalizeBreaks(request.body).trim() || undefined : undefined,
    design_html: request.designHtml?.trim() || undefined,
    language: request.language,
    invite_id: request.inviteId,
  };
}

export function fetchMailPreview(request: MailPreviewRequest): Promise<MailPreviewResult> {
  return apiJson<MailPreviewResult>(
    '/mail/preview',
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(toPreviewPayload(request)),
    },
    'Failed to render mail preview',
  );
}
