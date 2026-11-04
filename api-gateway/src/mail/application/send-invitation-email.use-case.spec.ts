import { NotFoundException } from '@nestjs/common';
import { SendInvitationEmailUseCase } from './send-invitation-email.use-case';
import { deliveryIdempotencyKey } from '../mail-invitation.helpers';
import {
  composerWith,
  INVITE_URL,
  mailRepo,
  txWith,
} from './testing/invite.fixture';

function build(campaignMail: unknown = null, invite?: unknown) {
  const tx = txWith();
  const { repo, delivered } = mailRepo(invite);
  const authoring = {
    findCampaignMail: jest.fn().mockResolvedValue(campaignMail),
  };
  const useCase = new SendInvitationEmailUseCase(
    tx as never,
    authoring as never,
    composerWith(tx, repo),
  );
  return { useCase, tx, repo, authoring, delivered };
}

describe('SendInvitationEmailUseCase', () => {
  it('single send without a campaign design still sends html in the default layout', async () => {
    const { useCase, delivered } = build(null);
    await useCase.execute({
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

  it('404 message when the invite is not visible', async () => {
    const { useCase } = build(null, null);
    await expect(
      useCase.execute({
        actorUserId: 'u',
        inviteId: 'x',
        subject: 's',
        body: 'b',
      }),
    ).rejects.toThrow(
      new NotFoundException('Invite not found or access denied'),
    );
  });

  it('delivery + outbox are written inside the tx callback and campaign mail is read OUTSIDE the tx client', async () => {
    const { useCase, tx, repo, authoring } = build(null);
    await useCase.execute({
      actorUserId: 'u',
      inviteId: 'inv-1',
      subject: 'S',
      body: 'B {{interview_url}}',
    });
    expect(repo.findInviteDetails).toHaveBeenCalledWith(
      'inv-1',
      'u',
      tx.client,
    );
    expect(authoring.findCampaignMail).toHaveBeenCalledWith('u', 'camp-1');
    expect(authoring.findCampaignMail.mock.calls[0]).toHaveLength(2);
    expect(repo.upsertDelivery.mock.calls[0][0]).toBe(tx.client);
    expect(repo.createOutbox).toHaveBeenCalledWith(tx.client, 'del-1');
    const order = [
      repo.upsertDelivery.mock.invocationCallOrder[0],
      repo.createOutbox.mock.invocationCallOrder[0],
      tx.commit.mock.invocationCallOrder[0],
    ];
    expect(order).toEqual([...order].sort((a, b) => a - b));
  });

  it('campaign snapshot subject/body/design win over the request on a single send', async () => {
    const { useCase, delivered } = build({
      content_snapshot: {
        subject: 'Snap {{campaign_title}}',
        body: 'Snap body {{interview_url}}',
        language: 'en',
      },
      design_html_snapshot: '<div class="snap">{{content_body}}</div>',
    });
    await useCase.execute({
      actorUserId: 'u',
      inviteId: 'inv-1',
      subject: 'Request subject',
      body: 'Request body {{interview_url}}',
    });
    const mail = delivered();
    expect(mail.subject).toBe('Snap Backend Engineer');
    expect(mail.body).toContain('Snap body');
    expect(mail.body).not.toContain('Request body');
    expect(mail.htmlBody).toContain('class="snap"');
  });

  it('uses a different idempotency key when the rendered payload changes', () => {
    const makeKey = deliveryIdempotencyKey;

    expect(makeKey('invite', 'Subject', 'Body', '<p>Body</p>')).toBe(
      makeKey('invite', 'Subject', 'Body', '<p>Body</p>'),
    );
    expect(makeKey('invite', 'Subject', 'Body', '<p>Body</p>')).not.toBe(
      makeKey('invite', 'Subject', 'Body', '<p>Corrected body</p>'),
    );
  });
});
