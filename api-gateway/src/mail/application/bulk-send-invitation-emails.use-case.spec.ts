import { BulkSendInvitationEmailsUseCase } from './bulk-send-invitation-emails.use-case';
import {
  composerWith,
  INVITE,
  INVITE_URL,
  mailRepo,
  txWith,
} from './testing/invite.fixture';

function build(
  options: {
    campaignMail?: unknown;
    repo?: ReturnType<typeof mailRepo>['repo'];
    producer?: { enqueue: jest.Mock };
  } = {},
) {
  const tx = txWith();
  const fixture = mailRepo();
  const repo = options.repo ?? fixture.repo;
  const producer = options.producer ?? {
    enqueue: jest.fn().mockResolvedValue('job'),
  };
  const useCase = new BulkSendInvitationEmailsUseCase(
    tx as never,
    {
      findCampaignMail: jest
        .fn()
        .mockResolvedValue(options.campaignMail ?? null),
    } as never,
    composerWith(tx, repo),
    producer as never,
  );
  const delivered = () =>
    repo.upsertDelivery.mock.calls[0][1] as {
      subject: string;
      body: string;
      htmlBody: string | null;
    };
  return { useCase, tx, repo, producer, delivered };
}

describe('BulkSendInvitationEmailsUseCase', () => {
  it('bulk send renders the chosen language, one CTA, formatted date and keeps the prompt sentence', async () => {
    const { useCase, delivered } = build();
    await useCase.execute({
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
    const mockProducer = {
      enqueue: jest.fn().mockResolvedValue('job-1'),
    };
    const { useCase } = build({ repo: mockRepo, producer: mockProducer });

    const result = await useCase.execute({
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

  it('every tx commits before any enqueue; outbox is written inside the tx; missing email is reported per item', async () => {
    const repo = {
      findInviteDetails: jest
        .fn()
        .mockImplementation((id: string) =>
          Promise.resolve(
            id === 'inv-1'
              ? INVITE
              : id === 'inv-2'
                ? { ...INVITE, invite_id: 'inv-2', email: '' }
                : null,
          ),
        ),
      upsertDelivery: jest.fn().mockResolvedValue({ id: 'del-1' }),
      createOutbox: jest.fn().mockResolvedValue(undefined),
    };
    const { useCase, tx, producer } = build({ repo });
    const result = await useCase.execute({
      actorUserId: 'u',
      inviteIds: ['inv-1', 'inv-2', 'inv-3'],
      subject: 'S',
      body: 'B {{interview_url}}',
    });
    expect(result).toMatchObject({ total: 3, succeeded: 1, failed: 2 });
    expect(result.details[1].error).toBe('Candidate email is missing');
    expect(result.details[2].error).toBe('Invite not found or access denied');
    expect(tx.execute).toHaveBeenCalledTimes(3);
    expect(producer.enqueue).toHaveBeenCalledTimes(1);
    const lastCommit = Math.max(...tx.commit.mock.invocationCallOrder);
    expect(lastCommit).toBeLessThan(
      producer.enqueue.mock.invocationCallOrder[0],
    );
    expect(repo.createOutbox.mock.invocationCallOrder[0]).toBeLessThan(
      tx.commit.mock.invocationCallOrder[0],
    );
  });

  it('a failing enqueue is swallowed (outbox relay covers it)', async () => {
    const { useCase } = build({
      producer: { enqueue: jest.fn().mockRejectedValue(new Error('down')) },
    });
    const result = await useCase.execute({
      actorUserId: 'u',
      inviteIds: ['inv-1'],
    });
    expect(result.succeeded).toBe(1);
    expect(result.details[0].status).toBe('QUEUED');
  });

  it('campaign snapshot wins over defaults but loses to the request', async () => {
    const { useCase, delivered } = build({
      campaignMail: {
        content_snapshot: {
          subject: 'Snap subject',
          body: 'Snap body {{interview_url}}',
          language: 'en',
        },
        design_html_snapshot: null,
      },
    });
    await useCase.execute({
      actorUserId: 'u',
      inviteIds: ['inv-1'],
      subject: '   ',
      body: 'Request body {{interview_url}}',
    });
    const stored = delivered();
    expect(stored.subject).toBe('Snap subject');
    expect(stored.body).toContain('Request body');
    expect(stored.body).not.toContain('Snap body');
  });

  it('organizationId: an invite of another organization fails, others still queue', async () => {
    const fixture = mailRepo();
    fixture.repo.findInviteDetails.mockImplementation((id: string) =>
      Promise.resolve(
        id === 'inv-b'
          ? { ...INVITE, invite_id: 'inv-b', organization_id: 'org-b' }
          : INVITE,
      ),
    );
    const { useCase } = build({ repo: fixture.repo });
    const result = await useCase.execute({
      actorUserId: 'u',
      inviteIds: ['inv-1', 'inv-b'],
      organizationId: 'org-1',
    });
    expect(result).toMatchObject({ total: 2, succeeded: 1, failed: 1 });
    expect(result.details[1]).toEqual({
      invite_id: 'inv-b',
      status: 'FAILED',
      error: 'Invite not found or access denied',
    });
    expect(fixture.repo.upsertDelivery).toHaveBeenCalledTimes(1);
  });

  it('without organizationId the legacy behaviour is unchanged', async () => {
    const fixture = mailRepo({ ...INVITE, organization_id: 'org-b' });
    const { useCase } = build({ repo: fixture.repo });
    const result = await useCase.execute({
      actorUserId: 'u',
      inviteIds: ['inv-1'],
    });
    expect(result.succeeded).toBe(1);
  });

  it('requireSendable re-checks each invite inside its transaction', async () => {
    const tx = txWith();
    const fixture = mailRepo();
    const audience = { isSendable: jest.fn().mockResolvedValue(false) };
    const useCase = new BulkSendInvitationEmailsUseCase(
      tx as never,
      { findCampaignMail: jest.fn().mockResolvedValue(null) } as never,
      composerWith(tx, fixture.repo),
      { enqueue: jest.fn() } as never,
      audience as never,
    );
    const result = await useCase.execute({
      actorUserId: 'u',
      inviteIds: ['inv-1'],
      organizationId: 'org-1',
      requireSendable: 'not_mailed',
    });
    expect(audience.isSendable).toHaveBeenCalledWith(
      tx.client,
      'inv-1',
      expect.any(Date),
      'not_mailed',
    );
    expect(result.details[0]).toMatchObject({
      status: 'FAILED',
      error: 'Invite is no longer sendable',
    });
    expect(fixture.repo.upsertDelivery).not.toHaveBeenCalled();
  });

  it('requireSendable locks first: the re-check runs before the invite is read FOR SHARE', async () => {
    const tx = txWith();
    const fixture = mailRepo();
    const order: string[] = [];
    const audience = {
      isSendable: jest.fn().mockImplementation(() => {
        order.push('isSendable');
        return Promise.resolve(false);
      }),
    };
    const composer = composerWith(tx, fixture.repo);
    const requireInvite = jest
      .spyOn(composer, 'requireInvite')
      .mockImplementation(() => {
        order.push('requireInvite');
        return Promise.reject(new Error('must not be reached'));
      });
    const useCase = new BulkSendInvitationEmailsUseCase(
      tx as never,
      { findCampaignMail: jest.fn().mockResolvedValue(null) } as never,
      composer,
      { enqueue: jest.fn() } as never,
      audience as never,
    );
    const result = await useCase.execute({
      actorUserId: 'u',
      inviteIds: ['inv-1'],
      organizationId: 'org-1',
      requireSendable: 'not_mailed',
    });
    expect(order).toEqual(['isSendable']);
    expect(requireInvite).not.toHaveBeenCalled();
    expect(result.details[0]).toMatchObject({
      error: 'Invite is no longer sendable',
    });
  });
});
