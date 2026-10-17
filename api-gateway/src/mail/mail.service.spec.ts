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

  const INVITE = {
    invite_id: 'inv-1',
    organization_id: 'org-1',
    campaign_id: 'camp-1',
    candidate_id: 'cand-1',
    full_name: 'Alex & Morgan',
    email: 'alex@example.com',
    campaign_title: 'Backend Engineer',
    organization_name: 'TalentLens',
    recruiter_name: 'Sam',
    token: 'invite-token',
    expires_at: new Date('2026-10-24T09:00:00.000Z'),
    language_preference: 'vi',
    reply_to: null,
  };
  const INVITE_URL = 'https://app.example.com/i/invite-token';

  function serviceWith(campaignMail: unknown = null) {
    const repo = {
      findInviteDetails: jest.fn().mockResolvedValue(INVITE),
      upsertDelivery: jest.fn().mockResolvedValue({ id: 'del-1' }),
      createOutbox: jest.fn().mockResolvedValue(undefined),
    };
    const svc = new MailService(
      { getClient: async () => ({ release: jest.fn() }) } as never,
      { execute: (fn: (c: unknown) => unknown) => fn({}) } as never,
      repo as never,
      { findCampaignMail: jest.fn().mockResolvedValue(campaignMail) } as never,
      undefined as never,
      {
        get: (key: string) =>
          key === 'PUBLIC_APP_URL' ? 'https://app.example.com/' : undefined,
      } as never,
      { enqueue: jest.fn().mockResolvedValue('job') } as never,
    );
    const delivered = () =>
      repo.upsertDelivery.mock.calls[0][1] as {
        subject: string;
        body: string;
        htmlBody: string | null;
      };
    return { svc, delivered };
  }

  it('bulk send renders the chosen language, one CTA, formatted date and keeps the prompt sentence', async () => {
    const { svc, delivered } = serviceWith();
    await svc.bulkSendInvitationEmails({
      actorUserId: 'u',
      inviteIds: ['inv-1'],
      subject: 'Interview for {{campaign_title}} until {{expires_at}}',
      body: 'Hello {{candidate_name}},\n\nWe invite you to interview for {{campaign_title}}.\n\n{{interview_url}}',
      language: 'en',
    });
    const mail = delivered();
    expect(mail.subject).toBe(
      'Interview for Backend Engineer until Oct 24, 2026, 4:00 PM',
    );
    expect(mail.htmlBody).toContain('>Start interview</a>');
    expect(mail.htmlBody).not.toContain('Bắt đầu phỏng vấn');
    expect(mail.htmlBody!.split(`href="${INVITE_URL}"`).length - 1).toBe(1);
    expect(mail.htmlBody).toContain(
      'We invite you to interview for Backend Engineer.',
    );
    expect(mail.htmlBody).toContain('Alex &amp; Morgan');
    expect(mail.htmlBody).not.toContain('{{');
    expect(mail.htmlBody).not.toMatch(/\d{4}-\d{2}-\d{2}T/);
    expect(mail.body).toContain(`Start interview: ${INVITE_URL}`);
  });

  it('single send without a campaign design still sends html in the default layout', async () => {
    const { svc, delivered } = serviceWith(null);
    await svc.sendInvitationEmail({
      actorUserId: 'u',
      inviteId: 'inv-1',
      subject: 'Thư mời',
      body: 'Chào {{candidate_name}},\n\n{{interview_url}}',
    });
    const mail = delivered();
    expect(mail.htmlBody).toContain('<!doctype html>');
    expect(mail.htmlBody).toContain('>Bắt đầu phỏng vấn</a>');
    expect(mail.htmlBody).toContain('24/10/2026 16:00');
    expect(mail.body).toContain(`Bắt đầu phỏng vấn: ${INVITE_URL}`);
  });

  it('preview with an invite id returns exactly the html that bulk send stores', async () => {
    const input = {
      subject: 'S {{campaign_title}}',
      body: 'Hi {{candidate_name}}\n\n{{interview_url}}',
      language: 'en' as const,
    };
    const { svc, delivered } = serviceWith();
    await svc.bulkSendInvitationEmails({
      actorUserId: 'u',
      inviteIds: ['inv-1'],
      ...input,
    });
    const preview = await svc.preview({
      actorUserId: 'u',
      inviteId: 'inv-1',
      ...input,
    });
    expect(preview.html).toBe(delivered().htmlBody);
    expect(preview.text).toBe(delivered().body);
  });

  it('rejects a client-supplied design that fails the design sanitizer', async () => {
    const { svc } = serviceWith();
    await expect(
      svc.preview({ actorUserId: 'u', designHtml: '<div>no slot</div>' }),
    ).rejects.toThrow('content_body');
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
