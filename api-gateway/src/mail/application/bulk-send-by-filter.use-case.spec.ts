import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';
import { audienceHash } from '../domain/bulk-audience-rules';
import { BulkSendByFilterUseCase } from './bulk-send-by-filter.use-case';

const ORG = '00000000-0000-4000-8000-000000000001';
const CAMP = '00000000-0000-4000-8000-000000000002';
const ids = (n: number) => Array.from({ length: n }, (_, i) => `inv-${i}`);

function build(
  resolved: string[],
  options: { member?: boolean; campaign?: unknown } = {},
) {
  const campaigns = {
    isOrgMember: jest.fn().mockResolvedValue(options.member ?? true),
  };
  const audience = {
    findCampaignInOrg: jest
      .fn()
      .mockResolvedValue(
        options.campaign === undefined ? { id: CAMP } : options.campaign,
      ),
    resolveInviteIds: jest.fn().mockResolvedValue(resolved),
  };
  const bulkSend = {
    execute: jest.fn().mockImplementation((c: { inviteIds: string[] }) =>
      Promise.resolve({
        total: c.inviteIds.length,
        succeeded: c.inviteIds.length,
        failed: 0,
        details: [],
      }),
    ),
  };
  return {
    useCase: new BulkSendByFilterUseCase(
      campaigns as never,
      audience as never,
      bulkSend as never,
    ),
    audience,
    bulkSend,
  };
}

const command = {
  actorUserId: 'u',
  organizationId: ORG,
  campaignId: CAMP,
  expectedCount: 100,
  subject: 'S',
};

describe('BulkSendByFilterUseCase', () => {
  it('403 / 404 before resolving recipients', async () => {
    const denied = build(ids(1), { member: false });
    await expect(denied.useCase.execute(command)).rejects.toThrow(
      ForbiddenException,
    );
    expect(denied.audience.resolveInviteIds).not.toHaveBeenCalled();

    const missing = build(ids(1), { campaign: null });
    await expect(missing.useCase.execute(command)).rejects.toThrow(
      new NotFoundException('Campaign not found'),
    );
    expect(missing.bulkSend.execute).not.toHaveBeenCalled();
  });

  it('resolves up to 501 and sends exactly the resolved ids in org scope', async () => {
    const { useCase, audience, bulkSend } = build(ids(100));
    const result = await useCase.execute(command);
    expect(audience.resolveInviteIds.mock.calls[0][1]).toBe(501);
    expect(bulkSend.execute).toHaveBeenCalledWith(
      expect.objectContaining({
        actorUserId: 'u',
        inviteIds: ids(100),
        subject: 'S',
        organizationId: ORG,
        requireSendable: 'not_mailed',
      }),
    );
    expect(result).toMatchObject({ succeeded: 100, skipped_stale: 0 });
  });

  it('the in-transaction re-check uses the scope HR confirmed, not a fixed one', async () => {
    for (const mailed of ['mailed', 'expiring', 'all'] as const) {
      const { useCase, bulkSend } = build(ids(100));
      await useCase.execute({ ...command, mailed });
      expect(bulkSend.execute).toHaveBeenCalledWith(
        expect.objectContaining({ requireSendable: mailed }),
      );
    }
  });

  it('fewer than expected: sends the rest and reports skipped_stale', async () => {
    const { useCase } = build(ids(97));
    await expect(useCase.execute(command)).resolves.toMatchObject({
      succeeded: 97,
      skipped_stale: 3,
    });
  });

  it('nobody left: no send, all stale', async () => {
    const { useCase, bulkSend } = build([]);
    await expect(useCase.execute(command)).resolves.toEqual({
      total: 0,
      succeeded: 0,
      failed: 0,
      details: [],
      skipped_stale: 100,
    });
    expect(bulkSend.execute).not.toHaveBeenCalled();
  });

  it('more than HR confirmed -> 409, nothing sent', async () => {
    const { useCase, bulkSend } = build(ids(101));
    await expect(useCase.execute(command)).rejects.toThrow(
      new ConflictException('Audience changed'),
    );
    expect(bulkSend.execute).not.toHaveBeenCalled();
  });

  it('over 500 -> 400, nothing sent', async () => {
    const { useCase, bulkSend } = build(ids(501));
    await expect(
      useCase.execute({ ...command, expectedCount: 500 }),
    ).rejects.toThrow(
      new BadRequestException('Audience exceeds 500 recipients'),
    );
    expect(bulkSend.execute).not.toHaveBeenCalled();
  });

  describe('with expected_hash (job 006, AC2.3)', () => {
    it('matching hash and count -> sends the resolved ids, skipped_stale 0', async () => {
      const { useCase, bulkSend } = build(ids(100));
      const result = await useCase.execute({
        ...command,
        expectedHash: audienceHash(ids(100)),
      });
      expect(bulkSend.execute).toHaveBeenCalledWith(
        expect.objectContaining({ inviteIds: ids(100) }),
      );
      expect(result.skipped_stale).toBe(0);
    });

    it('same count, different people -> 409, nothing sent', async () => {
      const swapped = [...ids(99), 'inv-new'];
      const { useCase, bulkSend } = build(swapped);
      await expect(
        useCase.execute({ ...command, expectedHash: audienceHash(ids(100)) }),
      ).rejects.toThrow(new ConflictException('Audience changed'));
      expect(bulkSend.execute).not.toHaveBeenCalled();
    });

    it('hash matches but expected_count differs -> 409', async () => {
      const { useCase, bulkSend } = build(ids(100));
      await expect(
        useCase.execute({
          ...command,
          expectedCount: 99,
          expectedHash: audienceHash(ids(100)),
        }),
      ).rejects.toThrow(ConflictException);
      expect(bulkSend.execute).not.toHaveBeenCalled();
    });

    it('fewer than previewed -> 409, not send-the-rest', async () => {
      const { useCase, bulkSend } = build(ids(97));
      await expect(
        useCase.execute({ ...command, expectedHash: audienceHash(ids(100)) }),
      ).rejects.toThrow(ConflictException);
      expect(bulkSend.execute).not.toHaveBeenCalled();
    });

    it('expected_hash null behaves as absent (count rule), not a permanent 409 (R2)', async () => {
      const { useCase, bulkSend } = build(ids(97));
      const result = await useCase.execute({
        ...command,
        expectedHash: null as unknown as undefined,
      });
      expect(bulkSend.execute).toHaveBeenCalledWith(
        expect.objectContaining({ inviteIds: ids(97) }),
      );
      expect(result.skipped_stale).toBe(3);
    });

    it('over 500 -> 400 before the hash is compared', async () => {
      const { useCase, bulkSend } = build(ids(501));
      await expect(
        useCase.execute({
          ...command,
          expectedCount: 500,
          expectedHash: '0'.repeat(64),
        }),
      ).rejects.toThrow(
        new BadRequestException('Audience exceeds 500 recipients'),
      );
      expect(bulkSend.execute).not.toHaveBeenCalled();
    });
  });
});
