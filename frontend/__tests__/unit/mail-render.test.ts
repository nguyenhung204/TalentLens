import { beforeEach, describe, expect, it, vi } from 'vitest';

const apiJson = vi.fn();
vi.mock('@/lib/api-client', () => ({ apiJson: (...args: unknown[]) => apiJson(...args) }));

import { fetchMailPreview, normalizeBreaks, toPreviewPayload } from '@/lib/mail-render';

describe('mail-render (preview client)', () => {
  beforeEach(() => apiJson.mockReset());

  it('normalizes CRLF and legacy literal \\n but never rewrites "/n" inside URLs', () => {
    expect(normalizeBreaks('a\r\nb\\nc')).toBe('a\nb\nc');
    expect(normalizeBreaks('see https://example.com/news')).toBe('see https://example.com/news');
  });

  it('builds the gateway payload with language and invite id', () => {
    expect(
      toPreviewPayload({
        subject: ' Hi ',
        body: 'Line\r\n\r\n{{interview_url}}',
        designHtml: '  ',
        language: 'en',
        inviteId: 'inv-1',
      }),
    ).toEqual({
      subject: 'Hi',
      body: 'Line\n\n{{interview_url}}',
      design_html: undefined,
      language: 'en',
      invite_id: 'inv-1',
    });
  });

  it('asks the gateway to render instead of rendering locally', async () => {
    apiJson.mockResolvedValue({ subject: 's', html: '<!doctype html>', text: 't' });
    const result = await fetchMailPreview({ body: 'x', designHtml: '<p>{{content_body}}</p>', language: 'vi' });
    expect(result.html).toBe('<!doctype html>');
    const [path, init] = apiJson.mock.calls[0] as [string, RequestInit];
    expect(path).toBe('/mail/preview');
    expect(init.method).toBe('POST');
    expect(JSON.parse(init.body as string)).toMatchObject({
      body: 'x',
      design_html: '<p>{{content_body}}</p>',
      language: 'vi',
    });
  });
});
