import { BadRequestException, NotFoundException } from '@nestjs/common';
import { CreateCustomTemplateUseCase } from './create-custom-template.use-case';
import { DesignResolver } from './design-resolver';

const tx = { execute: jest.fn((fn: (c: unknown) => unknown) => fn({})) };
const build = (repository: object) =>
  new CreateCustomTemplateUseCase(
    tx as never,
    repository as never,
    new DesignResolver(repository as never),
  );

describe('CreateCustomTemplateUseCase', () => {
  it('resolves design precedence and enforces tenant match', async () => {
    const repo = {
      isOrganizationMember: jest.fn().mockResolvedValue(true),
      findReleasedDesign: jest.fn().mockResolvedValue(null),
      findOrganizationDesign: jest.fn().mockResolvedValue({
        id: 'od-1',
        html: '<o>{{content_body}}</o>',
        organization_id: 'org-2',
      }),
      createCustomTemplate: jest.fn().mockResolvedValue({ id: 't' }),
    };
    const useCase = build(repo);
    const content = { subject: 'S', body: 'B', language: 'en' as const };
    await expect(
      useCase.execute('u', {
        organizationId: 'org-1',
        name: 'n',
        content,
        html: '',
        designVersionId: 'dv-missing',
      }),
    ).rejects.toThrow(new NotFoundException('Released mail design not found'));
    await expect(
      useCase.execute('u', {
        organizationId: 'org-1',
        name: 'n',
        content,
        html: '',
        organizationDesignId: 'od-1',
      }),
    ).rejects.toThrow(
      new NotFoundException('Organization mail design not found'),
    );
    await expect(
      useCase.execute('u', {
        organizationId: 'org-1',
        name: 'n',
        content,
        html: '',
      }),
    ).rejects.toThrow(
      new BadRequestException('Choose a released or organization mail design'),
    );
    await useCase.execute('u', {
      organizationId: 'org-1',
      name: 'n',
      content,
      html: '<s>{{content_body}}</s>',
    });
    expect(repo.createCustomTemplate).toHaveBeenCalledWith(
      {},
      {
        organizationId: 'org-1',
        name: 'n',
        language: 'en',
        html: expect.stringContaining('{{content_body}}'),
        content,
        designVersionId: undefined,
        organizationDesignId: undefined,
        userId: 'u',
      },
    );
    repo.isOrganizationMember.mockResolvedValue(false);
    await expect(
      useCase.execute('u', {
        organizationId: 'org-1',
        name: 'n',
        content,
        html: '<s>{{content_body}}</s>',
      }),
    ).rejects.toThrow(new NotFoundException('Organization not found'));
  });

  it('subject/body limits 998/100000', async () => {
    const useCase = build({
      isOrganizationMember: jest.fn().mockResolvedValue(true),
    });
    await expect(
      useCase.execute('u', {
        organizationId: 'org-1',
        name: 'n',
        content: { subject: 'x'.repeat(999), body: 'B', language: 'en' },
        html: '<s>{{content_body}}</s>',
      }),
    ).rejects.toThrow('Subject is required and must be at most 998 characters');
    await expect(
      useCase.execute('u', {
        organizationId: 'org-1',
        name: 'n',
        content: { subject: 'S', body: 'x'.repeat(100_001), language: 'en' },
        html: '<s>{{content_body}}</s>',
      }),
    ).rejects.toThrow('Body is required and must be at most 100000 characters');
  });

  it('a released design is used with its id and the tenant check passes (no organization scope)', async () => {
    const repo = {
      isOrganizationMember: jest.fn().mockResolvedValue(true),
      findReleasedDesign: jest
        .fn()
        .mockResolvedValue({ id: 'dv-1', html: '<r>{{content_body}}</r>' }),
      createCustomTemplate: jest.fn().mockResolvedValue({ id: 't' }),
    };
    await build(repo).execute('u', {
      organizationId: 'org-1',
      name: ' Tpl ',
      content: { subject: 'S', body: 'B', language: 'vi' },
      html: '',
      designVersionId: 'dv-1',
    });
    expect(repo.createCustomTemplate).toHaveBeenCalledWith(
      {},
      {
        organizationId: 'org-1',
        name: 'Tpl',
        language: 'vi',
        html: '<r>{{content_body}}</r>',
        content: { subject: 'S', body: 'B', language: 'vi' },
        designVersionId: 'dv-1',
        organizationDesignId: undefined,
        userId: 'u',
      },
    );
  });
});
