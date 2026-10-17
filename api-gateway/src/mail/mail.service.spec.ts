import { MailService } from './mail.service';

describe('MailService delivery rendering', () => {
  const service = new MailService(
    undefined as never,
    undefined as never,
    undefined as never,
    undefined as never,
    undefined as never,
    {
      get: (key: string) =>
        key === 'PUBLIC_APP_URL' ? 'https://app.example.com/' : undefined,
    } as never,
    undefined as never,
  );

  it('renders every template variable into the immutable delivery HTML snapshot', () => {
    const html = (
      service as unknown as {
        renderMailHtml: (
          design: string,
          body: string,
          invite: object,
        ) => string;
      }
    ).renderMailHtml(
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
    expect(html).not.toMatch(
      /{{(?:content_body|candidate_name|campaign_title|organization_name|recruiter_name|interview_url|expires_at)}}/,
    );
  });

  it('omits duplicate raw interview link from body when template design contains a CTA button with interview_url', () => {
    const html = (
      service as unknown as {
        renderMailHtml: (
          design: string,
          body: string,
          invite: object,
        ) => string;
      }
    ).renderMailHtml(
      '<div class="design"><p>{{content_body}}</p><a href="{{interview_url}}" class="cta">Bắt đầu phỏng vấn</a></div>',
      'Chào Alex,\n\nNhấn vào link bên dưới để bắt đầu phỏng vấn:\n{{interview_url}}\n\nTrân trọng.',
      {
        full_name: 'Alex',
        campaign_title: 'Backend Engineer',
        organization_name: 'TalentLens',
        recruiter_name: 'Sam',
        token: 'invite-token',
        expires_at: new Date('2026-09-20T00:00:00.000Z'),
      },
    );

    // The CTA button should be present
    expect(html).toContain(
      'href="https://app.example.com/i/invite-token" class="cta">Bắt đầu phỏng vấn</a>',
    );
    // But the body should NOT contain the duplicate raw link or leading text
    expect(html).not.toContain('Nhấn vào link bên dưới để bắt đầu phỏng vấn');
  });

  it('uses a different idempotency key when the rendered payload changes', () => {
    const makeKey = (
      service as unknown as {
        deliveryIdempotencyKey: (
          inviteId: string,
          subject: string,
          body: string,
          htmlBody: string | null,
        ) => string;
      }
    ).deliveryIdempotencyKey;

    expect(makeKey('invite', 'Subject', 'Body', '<p>Body</p>')).toBe(
      makeKey('invite', 'Subject', 'Body', '<p>Body</p>'),
    );
    expect(makeKey('invite', 'Subject', 'Body', '<p>Body</p>')).not.toBe(
      makeKey('invite', 'Subject', 'Body', '<p>Corrected body</p>'),
    );
  });

  it('handles bulkSendInvitationEmails with per-recipient personalization and partial failure reporting', async () => {
    const mockRepo = {
      findInviteDetails: jest.fn().mockImplementation((id: string) => {
        if (id === 'inv-1') {
          return Promise.resolve({
            invite_id: 'inv-1',
            organization_id: 'org-1',
            campaign_id: 'camp-1',
            candidate_id: 'cand-1',
            full_name: 'Alice',
            email: 'alice@example.com',
            campaign_title: 'Backend Dev',
            organization_name: 'TalentLens',
            recruiter_name: 'Bob',
            token: 'tok-1',
            expires_at: new Date('2026-10-01'),
            language_preference: 'en',
            reply_to: null,
          });
        }
        return Promise.resolve(null);
      }),
      upsertDelivery: jest.fn().mockResolvedValue({ id: 'del-1' }),
      createOutbox: jest.fn().mockResolvedValue({ id: 'out-1' }),
    };

    const mockAuthoringRepo = {
      findCampaignMail: jest.fn().mockResolvedValue(null),
    };

    const mockTx = {
      execute: jest
        .fn()
        .mockImplementation((fn: (client: any) => Promise<any>) =>
          fn({} as any),
        ),
    };

    const mockProducer = {
      enqueue: jest.fn().mockResolvedValue('job-1'),
    };

    const bulkService = new MailService(
      {} as any,
      mockTx as any,
      mockRepo as any,
      mockAuthoringRepo as any,
      undefined as any,
      {
        get: (key: string) =>
          key === 'PUBLIC_APP_URL' ? 'https://app.example.com/' : undefined,
      } as any,
      mockProducer as any,
    );

    const result = await bulkService.bulkSendInvitationEmails({
      actorUserId: 'actor-1',
      inviteIds: ['inv-1', 'inv-2'],
      subject: 'Interview for {{campaign_title}}',
      body: 'Hello {{candidate_name}}, url: {{interview_url}}',
    });

    expect(result.total).toBe(2);
    expect(result.succeeded).toBe(1);
    expect(result.failed).toBe(1);
    expect(result.details[0].status).toBe('QUEUED');
    expect(result.details[0].recipient).toBe('alice@example.com');
    expect(result.details[0].delivery_id).toBe('del-1');
    expect(result.details[1].status).toBe('FAILED');
    expect(result.details[1].error).toContain('not found');
    expect(mockProducer.enqueue).toHaveBeenCalledWith(
      'mail.delivery',
      { deliveryId: 'del-1' },
      expect.objectContaining({ jobId: 'mail-delivery:del-1' }),
    );
  });
});
