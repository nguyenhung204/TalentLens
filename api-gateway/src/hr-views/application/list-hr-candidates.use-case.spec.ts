import { ForbiddenException } from '@nestjs/common';
import { ListHrCandidatesUseCase } from './list-hr-candidates.use-case';

const ORG = '00000000-0000-4000-8000-000000000001';
const CAMP = '00000000-0000-4000-8000-000000000002';

function build(member = true) {
  const campaigns = { isOrgMember: jest.fn().mockResolvedValue(member) };
  const repo = {
    listPage: jest
      .fn()
      .mockResolvedValue({ items: [{ id: 'r1' }], total: 1200 }),
  };
  return {
    useCase: new ListHrCandidatesUseCase(campaigns as never, repo as never),
    campaigns,
    repo,
  };
}

describe('ListHrCandidatesUseCase', () => {
  it('403 before touching the repository for a non-member', async () => {
    const { useCase, repo } = build(false);
    await expect(
      useCase.execute({ userId: 'u', organizationId: ORG }),
    ).rejects.toThrow(new ForbiddenException('Organization access denied'));
    expect(repo.listPage).not.toHaveBeenCalled();
  });

  it('parses the filter, clamps paging and returns a PaginatedResponse', async () => {
    const { useCase, repo, campaigns } = build();
    const result = await useCase.execute({
      userId: 'u',
      organizationId: ORG,
      campaignId: CAMP,
      page: '2',
      pageSize: '1000',
      stage: 'reported',
      invite: 'sendable',
      mailed: 'not_mailed',
      fit: 'good,strong,bogus',
      sort: 'name',
      q: '  ngu ',
    });
    expect(campaigns.isOrgMember).toHaveBeenCalledWith('u', ORG);
    const [filter, bounds] = repo.listPage.mock.calls[0];
    expect(filter).toMatchObject({
      organizationId: ORG,
      campaignId: CAMP,
      stage: 'reported',
      invite: 'sendable',
      mailed: 'not_mailed',
      fit: ['good', 'strong'],
      sort: 'name',
      q: 'ngu',
    });
    expect(filter.now).toBeInstanceOf(Date);
    expect(bounds).toMatchObject({ limit: 100, offset: 100 });
    expect(result).toEqual({
      items: [{ id: 'r1' }],
      total: 1200,
      page: 2,
      pageSize: 100,
      totalPages: 12,
    });
  });

  it('defaults: no campaign, stage all, sort recent, page 1 / 20', async () => {
    const { useCase, repo } = build();
    await useCase.execute({ userId: 'u', organizationId: ORG });
    const [filter, bounds] = repo.listPage.mock.calls[0];
    expect(filter).toMatchObject({
      campaignId: null,
      stage: 'all',
      invite: null,
      mailed: 'all',
      fit: [],
      sort: 'recent',
      q: null,
    });
    expect(bounds).toMatchObject({ limit: 20, offset: 0 });
  });
});
