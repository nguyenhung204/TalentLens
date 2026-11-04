import { ForbiddenException } from '@nestjs/common';
import { ListCampaignsUseCase } from './list-campaigns.use-case';

const USER = 'user-1';
const ORG = 'org-1';

function build(member = true) {
  const campaignRepo = {
    isOrgMember: jest.fn().mockResolvedValue(member),
    findByOrg: jest.fn().mockResolvedValue({ items: [{ id: 'a' }], total: 25 }),
  };
  return {
    useCase: new ListCampaignsUseCase(campaignRepo as never),
    campaignRepo,
  };
}

describe('ListCampaignsUseCase', () => {
  it('list -> 403 for a non-member', async () => {
    const { useCase, campaignRepo } = build(false);
    await expect(useCase.execute(USER, ORG)).rejects.toThrow(
      new ForbiddenException('Organization access denied'),
    );
    expect(campaignRepo.findByOrg).not.toHaveBeenCalled();
  });

  it('list paginates with totalPages = ceil(total / pageSize)', async () => {
    const { useCase, campaignRepo } = build();
    await expect(useCase.execute(USER, ORG, 2, 10)).resolves.toEqual({
      items: [{ id: 'a' }],
      total: 25,
      page: 2,
      pageSize: 10,
      totalPages: 3,
    });
    expect(campaignRepo.findByOrg).toHaveBeenCalledWith(ORG, 2, 10);
  });

  it('defaults to page 1 / pageSize 10', async () => {
    const { useCase, campaignRepo } = build();
    const result = await useCase.execute(USER, ORG);
    expect(campaignRepo.findByOrg).toHaveBeenCalledWith(ORG, 1, 10);
    expect(result).toMatchObject({ page: 1, pageSize: 10, totalPages: 3 });
  });
});
