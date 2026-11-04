import { NotFoundException } from '@nestjs/common';
import { CreateOrganizationDesignUseCase } from './create-organization-design.use-case';

describe('CreateOrganizationDesignUseCase', () => {
  it('tenant check before the tx; 404 message; validated + sanitized insert', async () => {
    const tx = { execute: jest.fn((fn: (c: unknown) => unknown) => fn({})) };
    const repo = {
      isOrganizationMember: jest.fn().mockResolvedValue(false),
      createOrganizationDesign: jest.fn(),
    };
    const useCase = new CreateOrganizationDesignUseCase(
      tx as never,
      repo as never,
    );
    await expect(
      useCase.execute('u', {
        organizationId: 'org-1',
        name: 'n',
        language: 'en',
        html: '<div>{{content_body}}</div>',
        style: 's',
        source: 'CUSTOM',
      }),
    ).rejects.toThrow(new NotFoundException('Organization not found'));
    expect(repo.createOrganizationDesign).not.toHaveBeenCalled();
    expect(tx.execute).not.toHaveBeenCalled();
    repo.isOrganizationMember.mockResolvedValue(true);
    repo.createOrganizationDesign.mockResolvedValue({ id: 'od' });
    await useCase.execute('u', {
      organizationId: 'org-1',
      name: ' n ',
      language: 'vi',
      html: '<div>{{content_body}}</div>',
      style: ' s ',
      source: 'AI_GENERATED',
    });
    expect(repo.createOrganizationDesign).toHaveBeenCalledWith(
      {},
      {
        organization_id: 'org-1',
        name: 'n',
        language: 'vi',
        html: expect.stringContaining('{{content_body}}'),
        style: 's',
        source: 'AI_GENERATED',
        userId: 'u',
      },
    );
  });
});
