import { ForbiddenException } from '@nestjs/common';
import { ListCampaignGroupsUseCase } from './list-campaign-groups.use-case';

const ORG = '00000000-0000-4000-8000-000000000001';

function build(member = true) {
  const campaigns = { isOrgMember: jest.fn().mockResolvedValue(member) };
  const candidates = {
    countByCampaign: jest
      .fn()
      .mockResolvedValue({ items: [{ campaign_id: 'a' }], total: 1 }),
  };
  const reports = {
    countByCampaign: jest.fn().mockResolvedValue({ items: [], total: 0 }),
  };
  return {
    useCase: new ListCampaignGroupsUseCase(
      campaigns as never,
      candidates as never,
      reports as never,
    ),
    candidates,
    reports,
  };
}

describe('ListCampaignGroupsUseCase', () => {
  it('403 for a non-member', async () => {
    const { useCase, candidates, reports } = build(false);
    await expect(
      useCase.execute({
        userId: 'u',
        organizationId: ORG,
        scope: 'candidates',
      }),
    ).rejects.toThrow(new ForbiddenException('Organization access denied'));
    expect(candidates.countByCampaign).not.toHaveBeenCalled();
    expect(reports.countByCampaign).not.toHaveBeenCalled();
  });

  it('scope=candidates uses the candidate repository, pageSize 10 by default', async () => {
    const { useCase, candidates, reports } = build();
    const result = await useCase.execute({
      userId: 'u',
      organizationId: ORG,
      scope: 'candidates',
      invite: 'expiring',
    });
    const [filter, bounds] = candidates.countByCampaign.mock.calls[0];
    expect(filter).toMatchObject({ organizationId: ORG, invite: 'expiring' });
    expect(filter.now).toBeInstanceOf(Date);
    expect(bounds).toMatchObject({ limit: 10, offset: 0 });
    expect(reports.countByCampaign).not.toHaveBeenCalled();
    expect(result).toMatchObject({ total: 1, pageSize: 10, totalPages: 1 });
  });

  it('scope=reports uses the report repository; pageSize capped at 50', async () => {
    const { useCase, candidates, reports } = build();
    await useCase.execute({
      userId: 'u',
      organizationId: ORG,
      scope: 'reports',
      decision: 'none',
      pageSize: '500',
    });
    const [filter, bounds] = reports.countByCampaign.mock.calls[0];
    expect(filter).toMatchObject({ organizationId: ORG, decision: 'none' });
    expect(bounds.limit).toBe(50);
    expect(candidates.countByCampaign).not.toHaveBeenCalled();
  });
});
