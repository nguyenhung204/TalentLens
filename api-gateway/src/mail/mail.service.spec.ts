import { MailService } from './mail.service';

describe('MailService delivery rendering', () => {
  const service = new MailService(
    undefined as never,
    undefined as never,
    undefined as never,
    undefined as never,
    undefined as never,
    { get: (key: string) => key === 'PUBLIC_APP_URL' ? 'https://app.example.com/' : undefined } as never,
    undefined as never,
  );

  it('renders every template variable into the immutable delivery HTML snapshot', () => {
    const html = (service as unknown as {
      renderMailHtml: (design: string, body: string, invite: object) => string;
    }).renderMailHtml(
      '<h1>{{campaign_title}}</h1><p>{{content_body}}</p><a href="{{interview_url}}">{{candidate_name}}</a><small>{{organization_name}} / {{recruiter_name}} / {{expires_at}}</small>',
      'Hello <candidate>\nWelcome',
      {
        full_name: 'Alex & Morgan',
        campaign_title: 'Backend Engineer',
        organization_name: 'TalentLens',
        recruiter_name: 'Sam',
        token: 'invite-token',
        expires_at: new Date('2026-09-20T00:00:00.000Z'),
      },
    );

    expect(html).toContain('Backend Engineer');
    expect(html).toContain('Hello &lt;candidate&gt;<br>Welcome');
    expect(html).toContain('https://app.example.com/i/invite-token');
    expect(html).toContain('Alex &amp; Morgan');
    expect(html).not.toMatch(/{{(?:content_body|candidate_name|campaign_title|organization_name|recruiter_name|interview_url|expires_at)}}/);
  });

  it('uses a different idempotency key when the rendered payload changes', () => {
    const makeKey = (service as unknown as {
      deliveryIdempotencyKey: (
        inviteId: string,
        subject: string,
        body: string,
        htmlBody: string | null,
      ) => string;
    }).deliveryIdempotencyKey;

    expect(makeKey('invite', 'Subject', 'Body', '<p>Body</p>')).toBe(
      makeKey('invite', 'Subject', 'Body', '<p>Body</p>'),
    );
    expect(makeKey('invite', 'Subject', 'Body', '<p>Body</p>')).not.toBe(
      makeKey('invite', 'Subject', 'Body', '<p>Corrected body</p>'),
    );
  });
});
