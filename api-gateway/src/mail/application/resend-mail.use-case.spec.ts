import { BadRequestException } from '@nestjs/common';
import { ResendMailUseCase } from './resend-mail.use-case';
import { ListMailDeliveriesUseCase } from './list-mail-deliveries.use-case';
import { composerWith, INVITE, txWith } from './testing/invite.fixture';

function build(repo: object) {
  const tx = txWith();
  const useCase = new ResendMailUseCase(
    tx as never,
    repo as never,
    composerWith(tx, repo),
    new ListMailDeliveriesUseCase(repo as never),
  );
  return { useCase, tx };
}

describe('ResendMailUseCase', () => {
  it('rejects a delivery that is not bounced/failed', async () => {
    const { useCase } = build({
      findByIdForUser: jest.fn().mockResolvedValue({ status: 'SENT' }),
    });
    await expect(
      useCase.execute({ userId: 'u', deliveryId: 'd' }),
    ).rejects.toThrow(
      new BadRequestException('Only bounced or failed mail can be resent'),
    );
  });

  it('clones inside the tx, then outbox + audit in the same tx, re-rendering legacy shells', async () => {
    const current = {
      id: 'del-old',
      organization_id: 'org-1',
      invite_id: 'inv-1',
      status: 'FAILED',
      sender: 'Sam via TalentLens <old@example.com>',
      subject: 'Subject',
      body: 'Body {{interview_url}}',
      html_body: '<html>{{content_body}}</html>',
      idempotency_key: 'key',
    };
    const repo = {
      findByIdForUser: jest.fn().mockResolvedValue(current),
      findInviteDetails: jest.fn().mockResolvedValue(INVITE),
      cloneForResend: jest.fn().mockResolvedValue({ id: 'del-new' }),
      createOutbox: jest.fn().mockResolvedValue(undefined),
      createAuditLog: jest.fn().mockResolvedValue(undefined),
    };
    const { useCase, tx } = build(repo);
    await expect(
      useCase.execute({ userId: 'u', deliveryId: 'del-old' }),
    ).resolves.toEqual({ id: 'del-new' });
    expect(repo.findInviteDetails).toHaveBeenCalledWith(
      'inv-1',
      'u',
      tx.client,
    );
    const [client, id, userId, sender, key, status, html] = repo.cloneForResend
      .mock.calls[0] as [
      unknown,
      string,
      string,
      string,
      string,
      string,
      string,
    ];
    expect(client).toBe(tx.client);
    expect([id, userId, status]).toEqual(['del-old', 'u', 'QUEUED']);
    expect(sender).toBe('Sam via TalentLens <interviews@mail.talentlens.vn>');
    expect(key).toMatch(/^key:resend:\d+$/);
    expect(html).not.toContain('{{content_body}}');
    expect(html).toContain('https://app.example.com/i/invite-token');
    expect(repo.createOutbox).toHaveBeenCalledWith(tx.client, 'del-new');
    expect(repo.createAuditLog).toHaveBeenCalledWith(
      tx.client,
      'org-1',
      'u',
      'del-new',
      'del-old',
    );
    expect(repo.createAuditLog.mock.invocationCallOrder[0]).toBeLessThan(
      tx.commit.mock.invocationCallOrder[0],
    );
  });

  it('a delivery without legacy placeholders is cloned with its html unchanged', async () => {
    const repo = {
      findByIdForUser: jest.fn().mockResolvedValue({
        id: 'del-old',
        organization_id: 'org-1',
        invite_id: null,
        status: 'BOUNCED',
        sender: 'x <a@b>',
        subject: 'S',
        body: 'B',
        html_body: '<p>final</p>',
        idempotency_key: 'k',
      }),
      findInviteDetails: jest.fn(),
      cloneForResend: jest.fn().mockResolvedValue({ id: 'del-new' }),
      createOutbox: jest.fn(),
      createAuditLog: jest.fn(),
    };
    const { useCase } = build(repo);
    await useCase.execute({ userId: 'u', deliveryId: 'del-old' });
    expect(repo.findInviteDetails).not.toHaveBeenCalled();
    expect(repo.cloneForResend.mock.calls[0][6]).toBe('<p>final</p>');
  });
});
