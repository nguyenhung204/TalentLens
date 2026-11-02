import { ConfigService } from '@nestjs/config';
import { AuthService } from './auth.service';

describe('AuthService password reset mail', () => {
  afterEach(() => jest.restoreAllMocks());

  it('sends the shared layout with html and text, escaping the address', async () => {
    const fetchMock = jest
      .spyOn(globalThis, 'fetch')
      .mockResolvedValue(new Response('{}', { status: 200 }));
    const service = new AuthService(
      new ConfigService({
        RESEND_API_KEY: 'key',
        PUBLIC_APP_URL: 'https://talentlens.vn/',
        MAIL_FROM_ADDRESS: 'no-reply@talentlens.vn',
      }),
      undefined as never,
      undefined as never,
      undefined as never,
      undefined as never,
      undefined as never,
      undefined as never,
    );

    const sent = await (
      service as unknown as {
        sendPasswordResetEmail: (e: string, t: string) => Promise<boolean>;
      }
    ).sendPasswordResetEmail('a<b>@corp.vn', 't k');

    expect(sent).toBe(true);
    const payload = JSON.parse(
      (fetchMock.mock.calls[0][1] as RequestInit).body as string,
    ) as { html: string; text: string; subject: string };
    const url = 'https://talentlens.vn/reset-password?token=t%20k';
    expect(payload.html.startsWith('<!doctype html>')).toBe(true);
    expect(payload.html).toContain('a&lt;b&gt;@corp.vn');
    expect(payload.html).not.toContain('a<b>');
    expect(payload.html.split(`href="${url}"`).length - 1).toBe(1);
    expect(payload.html).toContain('Reset password');
    expect(payload.text).toContain(url);
    expect(payload.subject).toContain('Reset your TalentLens password');
  });
});
