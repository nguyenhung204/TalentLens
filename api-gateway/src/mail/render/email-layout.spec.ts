import * as fs from 'node:fs';
import * as path from 'node:path';
import { fillMailVariables } from './invitation-mail';
import {
  DEFAULT_DESIGN_SHELL,
  MAIL_STRINGS,
  MAIL_THEMES,
  buildDesignShell,
  formatMailDate,
  renderInvitationMail,
  renderPasswordResetMail,
  type MailLanguage,
  type MailThemeName,
} from './index';

const INIT_DB = path.resolve(__dirname, '../../../../docker/init-db');
const INVITE_URL = 'https://talentlens.vn/i/tok_abc123';
const EXPIRES = new Date('2026-10-24T09:00:00.000Z');

/** Bodies of the seeded system templates after migrations 34 + 40. */
const SEED_BODIES: Record<MailLanguage, string> = {
  en: 'Hello {{candidate_name}},\n\nWe would like to invite you to interview for {{campaign_title}} at {{organization_name}}.\n\nStart your interview here:\n{{interview_url}}\n\nBest regards,\n{{recruiter_name}}',
  vi: 'Chào {{candidate_name}},\n\n{{organization_name}} trân trọng mời bạn tham gia phỏng vấn cho vị trí {{campaign_title}}.\n\nBắt đầu phỏng vấn tại đây:\n{{interview_url}}\n\nTrân trọng,\n{{recruiter_name}}',
};

const SIGN_OFF: Record<MailLanguage, string> = {
  en: 'Best regards,',
  vi: 'Trân trọng,',
};

const invite = (language: MailLanguage) => ({
  full_name: language === 'vi' ? 'Nguyễn Thị Ánh Dương' : 'Alex <Morgan>',
  campaign_title: language === 'vi' ? 'Kỹ sư Backend' : 'Backend Engineer',
  organization_name: 'Công ty Ánh Sáng & Co',
  recruiter_name: 'Trần Văn Hưng',
  expires_at: EXPIRES,
});

function render(
  language: MailLanguage,
  designHtml: string | null,
  body = SEED_BODIES[language],
) {
  return renderInvitationMail({
    language,
    subjectTemplate: 'Invitation {{campaign_title}}',
    bodyTemplate: body,
    designHtml,
    inviteUrl: INVITE_URL,
    invite: invite(language),
  });
}

describe('system template body order (migration 40)', () => {
  it.each(['en', 'vi'] as const)(
    '%s: the CTA button renders before the sign-off',
    (language) => {
      const { html } = render(language, null);
      const cta = html.indexOf(`href="${INVITE_URL}"`);
      const signOff = html.indexOf(SIGN_OFF[language]);
      expect(cta).toBeGreaterThan(-1);
      expect(signOff).toBeGreaterThan(cta);
    },
  );
});

function ctaAnchors(html: string): number {
  return html.split(`href="${INVITE_URL}"`).length - 1;
}

/** Shared assertions every outgoing message must satisfy. */
function expectEmailSafe(html: string) {
  expect(html.startsWith('<!doctype html>')).toBe(true);
  expect(html).toContain('<meta charset="utf-8">');
  expect(html).toContain('name="viewport"');
  expect(html).toMatch(/<title>[^<]+<\/title>/);
  expect(html).toContain('display:none;max-height:0');
  expect(html).not.toContain('{{');
  expect(html).not.toContain('\n');
  expect(html).not.toMatch(/\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/);
  expect(html).not.toMatch(/<(style|main|section)\b/i);
  expect(html).not.toMatch(/\bclass=/);
  expect(html).not.toContain('Georgia');
  expect(html).not.toMatch(/text-align:\s*center/);
  expect(html).toContain('width="600"');
  expect(html).toContain('max-width:600px');
}

describe('email layout — system designs × language', () => {
  const themes: MailThemeName[] = ['professional', 'modern', 'warm'];
  for (const theme of themes) {
    for (const language of ['vi', 'en'] as const) {
      it(`${theme}/${language} renders one localized CTA and keeps every sentence`, () => {
        const mail = render(language, buildDesignShell(MAIL_THEMES[theme]));
        expectEmailSafe(mail.html);
        expect(ctaAnchors(mail.html)).toBe(1);
        expect(mail.html).toContain(`>${MAIL_STRINGS[language].inviteCta}</a>`);
        const other = language === 'vi' ? 'en' : 'vi';
        expect(mail.html).not.toContain(MAIL_STRINGS[other].inviteCta);
        expect(mail.html).toContain(`bgcolor="${MAIL_THEMES[theme].accent}"`);
        // Every sentence survives (only the bare link line is replaced by the CTA).
        const prompt =
          language === 'vi'
            ? 'Bắt đầu phỏng vấn tại đây:'
            : 'Start your interview here:';
        expect(mail.html).toContain(prompt);
        expect(mail.text).toContain(prompt);
        expect(mail.html).toContain(
          language === 'vi' ? '24/10/2026 16:00' : 'Oct 24, 2026, 4:00 PM',
        );
        expect(mail.html).toMatchSnapshot();
        expect(mail.text).toMatchSnapshot();
      });
    }
  }

  it('modern header paints a solid colour before the gradient', () => {
    const shell = buildDesignShell(MAIL_THEMES.modern);
    expect(shell).toMatch(
      /bgcolor="#4c1d95"[^>]*background-color:#4c1d95;background-image:linear-gradient/,
    );
  });
});

describe('email layout — default design and body handling', () => {
  for (const language of ['vi', 'en'] as const) {
    it(`default layout (${language}) is complete without a design`, () => {
      const mail = render(language, null, MAIL_STRINGS[language].defaultBody);
      expectEmailSafe(mail.html);
      expect(ctaAnchors(mail.html)).toBe(1);
      expect(mail.html).toContain(`<html lang="${language}"`);
      expect(mail.text).toContain(
        `${MAIL_STRINGS[language].inviteCta}: ${INVITE_URL}`,
      );
      expect(mail.html).toMatchSnapshot();
    });
  }

  it('keeps the invitation sentence when it directly precedes the link', () => {
    const mail = render(
      'en',
      DEFAULT_DESIGN_SHELL,
      'Hello {{candidate_name}},\n\nWe invite you to interview for {{campaign_title}}.\n\n{{interview_url}}\n\nBest,\n{{recruiter_name}}',
    );
    expect(mail.html).toContain(
      'We invite you to interview for Backend Engineer.',
    );
    expect(mail.html).toContain('Hello Alex &lt;Morgan&gt;,');
    expect(ctaAnchors(mail.html)).toBe(1);
    // CTA sits where the link was: after the invitation, before the sign-off.
    const cta = mail.html.indexOf(`href="${INVITE_URL}"`);
    expect(mail.html.indexOf('We invite you')).toBeLessThan(cta);
    expect(mail.html.indexOf('Best,')).toBeGreaterThan(cta);
    expect(mail.text.split('\n\n')).toEqual([
      'Hello Alex <Morgan>,',
      'We invite you to interview for Backend Engineer.',
      `Start interview: ${INVITE_URL}`,
      'Best,\nTrần Văn Hưng',
      'This invitation expires on Oct 24, 2026, 4:00 PM.',
      '—',
      'Công ty Ánh Sáng & Co · Sent via TalentLens',
    ]);
  });

  it('turns single newlines into <br> and blank lines into paragraphs', () => {
    const mail = render('en', null, 'Line one\nLine two\n\nNext para');
    expect(mail.html).toContain('Line one<br>Line two</p>');
    expect(mail.html).toContain('>Next para</p>');
  });

  it('does not rewrite "/n" inside URLs and still converts legacy literal \\n', () => {
    const mail = render('en', null, 'See https://example.com/news\\n\\nThanks');
    expect(mail.html).toContain('https://example.com/news</p>');
    expect(mail.html).toContain('>Thanks</p>');
  });

  it('legacy shells with their own CTA keep exactly one button', () => {
    const sql28 = fs.readFileSync(
      path.join(INIT_DB, '28-mail-authoring.sql'),
      'utf8',
    );
    const legacyShells = [...sql28.matchAll(/'(<!doctype html>[^']*)'/g)];
    expect(legacyShells).toHaveLength(3);
    for (const [, legacy] of legacyShells) {
      const mail = render('en', legacy);
      expect(ctaAnchors(mail.html)).toBe(1);
      expect(mail.html).toContain('Oct 24, 2026, 4:00 PM');
      expect(mail.html).not.toContain('{{');
      expect(mail.html).not.toContain('Georgia');
      expect(mail.html).toContain('<meta charset="utf-8">');
    }
  });

  it('migration 39 seeds exactly the shells produced by buildDesignShell', () => {
    const sql39 = fs.readFileSync(
      path.join(INIT_DB, '39-email-safe-system-designs.sql'),
      'utf8',
    );
    for (const theme of ['professional', 'modern', 'warm'] as const) {
      const literal = buildDesignShell(MAIL_THEMES[theme]).replaceAll(
        "'",
        "''",
      );
      expect(sql39).toContain(`('${theme}', '`);
      expect(sql39).toContain(`'${literal}'`);
    }
  });
});

describe('formatMailDate', () => {
  it('formats per language in the default timezone', () => {
    expect(formatMailDate(EXPIRES, 'vi')).toBe('24/10/2026 16:00');
    expect(formatMailDate(EXPIRES, 'en')).toBe('Oct 24, 2026, 4:00 PM');
    expect(formatMailDate('2026-10-24T17:05:00Z', 'vi')).toBe(
      '25/10/2026 00:05',
    );
  });
});

describe('password reset mail', () => {
  it('uses the shared layout, escapes the address and has one CTA', () => {
    const resetUrl = 'https://talentlens.vn/reset-password?token=a%2Bb';
    const mail = renderPasswordResetMail({
      email: 'x"<script>@evil.vn',
      resetUrl,
    });
    expectEmailSafe(mail.html);
    expect(mail.html).not.toContain('<script>');
    expect(mail.html).toContain('x&quot;&lt;script&gt;@evil.vn');
    expect(mail.html.split(`href="${resetUrl}"`).length - 1).toBe(1);
    expect(mail.text).toContain(
      `Đặt lại mật khẩu / Reset password: ${resetUrl}`,
    );
    expect(mail.html).toMatchSnapshot();
  });
});

describe('placeholder lookup ignores the prototype chain', () => {
  it('drops {{constructor}} from a design shell instead of crashing', () => {
    const shell = `<table><tr><td>{{constructor}}{{__proto__}}{{content_body}}</td></tr></table>`;
    const { html } = render('en', shell);
    expect(html).not.toContain('{{');
    expect(html).not.toContain('function');
  });

  it('leaves {{constructor}} untouched in subject/body text', () => {
    expect(fillMailVariables('Hi {{constructor}}', { a: 'b' })).toBe(
      'Hi {{constructor}}',
    );
  });
});

describe('legacy shell strings follow the campaign language', () => {
  const viShell =
    '<!doctype html><html><body><div>{{content_body}}</div><p><a href="{{interview_url}}" style="color:#fff">Bắt đầu phỏng vấn</a></p><p>Liên kết hết hạn vào {{expires_at}}.</p></body></html>';
  const enShell =
    '<!doctype html><html><body><div>{{content_body}}</div><p><a href="{{interview_url}}">Start interview</a></p><p>This invitation expires on {{expires_at}}.</p></body></html>';

  it('en campaign: a Vietnamese CTA and expiry line are replaced', () => {
    const { html } = render('en', viShell);
    expect(html).toContain('>Start interview</a>');
    expect(html).not.toContain('Bắt đầu phỏng vấn');
    expect(html).not.toContain('Liên kết hết hạn');
    expect(html).toContain('This invitation expires on');
  });

  it('vi campaign: an English CTA and expiry line are replaced', () => {
    const { html } = render('vi', enShell);
    expect(html).toContain('>Bắt đầu phỏng vấn</a>');
    expect(html).not.toContain('Start interview');
    expect(html).not.toContain('This invitation expires on');
  });

  it('keeps a custom CTA label untouched', () => {
    const custom = viShell.replace('Bắt đầu phỏng vấn', 'Vào phòng thi ngay');
    expect(render('en', custom).html).toContain('>Vào phòng thi ngay</a>');
  });
});
