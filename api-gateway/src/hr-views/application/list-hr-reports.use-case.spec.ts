import { ForbiddenException } from '@nestjs/common';
import { ListHrReportsUseCase } from './list-hr-reports.use-case';

const ORG = '00000000-0000-4000-8000-000000000001';

function build(member = true) {
  const campaigns = { isOrgMember: jest.fn().mockResolvedValue(member) };
  const repo = {
    listPage: jest.fn().mockResolvedValue({ items: [], total: 80 }),
  };
  return {
    useCase: new ListHrReportsUseCase(campaigns as never, repo as never),
    repo,
  };
}

describe('ListHrReportsUseCase', () => {
  it('403 for a non-member, repository untouched', async () => {
    const { useCase, repo } = build(false);
    await expect(
      useCase.execute({ userId: 'u', organizationId: ORG }),
    ).rejects.toThrow(new ForbiddenException('Organization access denied'));
    expect(repo.listPage).not.toHaveBeenCalled();
  });

  it('maps decision / tag / reeval / fit; a page beyond the end keeps total', async () => {
    const { useCase, repo } = build();
    const result = await useCase.execute({
      userId: 'u',
      organizationId: ORG,
      decision: 'none',
      integrityTag: 'red',
      reeval: 'true',
      fit: 'low',
      page: '999',
    });
    expect(repo.listPage.mock.calls[0][0]).toMatchObject({
      organizationId: ORG,
      campaignId: null,
      decision: 'none',
      integrityTag: 'RED',
      reeval: true,
      fit: ['low'],
      sort: 'recent',
    });
    expect(result).toMatchObject({
      items: [],
      total: 80,
      page: 999,
      totalPages: 4,
    });
  });
});
