import { ForbiddenException } from '@nestjs/common';
import { ListHrMailUseCase } from './list-hr-mail.use-case';

const ORG = '00000000-0000-4000-8000-000000000001';

function build(member = true) {
  const campaigns = { isOrgMember: jest.fn().mockResolvedValue(member) };
  const repo = {
    listPage: jest.fn().mockResolvedValue({ items: [], total: 10 }),
  };
  return {
    useCase: new ListHrMailUseCase(campaigns as never, repo as never),
    repo,
  };
}

describe('ListHrMailUseCase', () => {
  it('403 for a non-member', async () => {
    const { useCase, repo } = build(false);
    await expect(
      useCase.execute({ userId: 'u', organizationId: ORG }),
    ).rejects.toThrow(new ForbiddenException('Organization access denied'));
    expect(repo.listPage).not.toHaveBeenCalled();
  });

  it('passes status=problem through and ignores unknown statuses', async () => {
    const { useCase, repo } = build();
    await useCase.execute({
      userId: 'u',
      organizationId: ORG,
      status: 'problem',
      q: ' a ',
    });
    expect(repo.listPage.mock.calls[0][0]).toEqual({
      organizationId: ORG,
      campaignId: null,
      q: 'a',
      status: 'problem',
    });
    await useCase.execute({
      userId: 'u',
      organizationId: ORG,
      status: 'weird',
    });
    expect(repo.listPage.mock.calls[1][0].status).toBeNull();
  });
});
