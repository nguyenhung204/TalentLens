import { NotFoundException } from '@nestjs/common';
import { RedisProposalQuota } from '../../infrastructure/redis-proposal-quota';
import { GetAiProposalStatusUseCase } from './get-ai-proposal-status.use-case';

const campaignId = '11111111-1111-1111-1111-111111111111';
const userId = '22222222-2222-2222-2222-222222222222';

describe('GetAiProposalStatusUseCase', () => {
  it('returns correct remaining status', async () => {
    const campaignRepo = {
      findScoped: jest
        .fn()
        .mockResolvedValue({ id: campaignId, status: 'draft' }),
    };
    const mockRedis = { get: jest.fn().mockResolvedValue('1') };
    const useCase = new GetAiProposalStatusUseCase(
      campaignRepo as any,
      new RedisProposalQuota(mockRedis as any),
    );
    const status = await useCase.execute(userId, campaignId);
    expect(status.max_changes).toBe(3);
    expect(status.remaining_changes).toBe(2);
    expect(status.used).toBe(1);
  });

  it('-> 404 "Campaign not found"', async () => {
    const campaignRepo = { findScoped: jest.fn().mockResolvedValue(null) };
    const quota = { used: jest.fn(), increment: jest.fn() };
    const useCase = new GetAiProposalStatusUseCase(campaignRepo as any, quota);
    await expect(useCase.execute(userId, campaignId)).rejects.toThrow(
      new NotFoundException('Campaign not found'),
    );
    expect(quota.used).not.toHaveBeenCalled();
  });

  it('never reports negative remaining changes', async () => {
    const campaignRepo = {
      findScoped: jest.fn().mockResolvedValue({ id: campaignId }),
    };
    const quota = {
      used: jest.fn().mockResolvedValue(7),
      increment: jest.fn(),
    };
    const useCase = new GetAiProposalStatusUseCase(campaignRepo as any, quota);
    await expect(useCase.execute(userId, campaignId)).resolves.toEqual({
      remaining_changes: 0,
      max_changes: 3,
      used: 7,
    });
  });
});
