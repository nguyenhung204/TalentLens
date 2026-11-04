import { BadRequestException, NotFoundException } from '@nestjs/common';
import { AttachCampaignMailUseCase } from './attach-campaign-mail.use-case';
import { DesignResolver } from './design-resolver';

const tx = {
  execute: jest.fn((callback: (client: unknown) => unknown) => callback({})),
};
const build = (repository: object) =>
  new AttachCampaignMailUseCase(
    tx as never,
    repository as never,
    new DesignResolver(repository as never),
  );

describe('AttachCampaignMailUseCase', () => {
  it('attaches a custom template without requiring a separate design selection', async () => {
    const repository = {
      getCampaignOrganization: jest
        .fn()
        .mockResolvedValue({ organization_id: 'org-1' }),
      findCustomTemplate: jest.fn().mockResolvedValue({
        id: 'template-1',
        organization_id: 'org-1',
        design_html_snapshot: '<html>{{content_body}}</html>',
        source_design_version_id: null,
        source_organization_design_id: null,
      }),
      attachCampaignMail: jest
        .fn()
        .mockResolvedValue({ campaign_id: 'campaign-1' }),
      findReleasedDesign: jest.fn(),
      findOrganizationDesign: jest.fn(),
    };
    const useCase = build(repository);

    await useCase.execute('user-1', 'campaign-1', {
      customTemplateId: 'template-1',
      content: { subject: 'Subject', body: 'Body', language: 'en' },
    });

    expect(repository.findCustomTemplate).toHaveBeenCalledWith(
      'user-1',
      'template-1',
    );
    expect(repository.findReleasedDesign).not.toHaveBeenCalled();
    expect(repository.findOrganizationDesign).not.toHaveBeenCalled();
    expect(repository.attachCampaignMail).toHaveBeenCalledWith(
      {},
      {
        campaignId: 'campaign-1',
        userId: 'user-1',
        html: '<html>{{content_body}}</html>',
        content: { subject: 'Subject', body: 'Body', language: 'en' },
        designVersionId: undefined,
        organizationDesignId: undefined,
        customTemplateId: 'template-1',
      },
    );
  });

  it('messages for campaign/template/tenant failures and saveAsCustomTemplate', async () => {
    const repo = {
      getCampaignOrganization: jest.fn().mockResolvedValue(null),
      findCustomTemplate: jest.fn().mockResolvedValue(null),
      findReleasedDesign: jest.fn().mockResolvedValue({
        id: 'dv-1',
        html: '<r>{{content_body}}</r>',
      }),
      attachCampaignMail: jest.fn().mockResolvedValue(null),
      createCustomTemplate: jest.fn().mockResolvedValue({ id: 't' }),
    };
    const useCase = build(repo);
    const content = { subject: 'S', body: 'B', language: 'vi' as const };
    await expect(
      useCase.execute('u', 'c', { content, designVersionId: 'dv-1' }),
    ).rejects.toThrow(new NotFoundException('Campaign not found'));
    repo.getCampaignOrganization.mockResolvedValue({
      organization_id: 'org-1',
    });
    await expect(
      useCase.execute('u', 'c', { content, customTemplateId: 'ct' }),
    ).rejects.toThrow(new NotFoundException('Custom mail template not found'));
    repo.findCustomTemplate.mockResolvedValue({
      id: 'ct',
      organization_id: 'org-2',
      design_html_snapshot: '<t>{{content_body}}</t>',
      source_design_version_id: null,
      source_organization_design_id: null,
    });
    await expect(
      useCase.execute('u', 'c', { content, customTemplateId: 'ct' }),
    ).rejects.toThrow(new NotFoundException('Custom mail template not found'));
    await expect(
      useCase.execute('u', 'c', { content, designVersionId: 'dv-1' }),
    ).rejects.toThrow(new NotFoundException('Campaign not found'));
    repo.attachCampaignMail.mockResolvedValue({
      campaign_id: 'c',
      organization_id: 'org-1',
    });
    await expect(
      useCase.execute('u', 'c', {
        content,
        designVersionId: 'dv-1',
        saveAsCustomTemplate: true,
      }),
    ).rejects.toThrow(
      new BadRequestException('A custom template name is required'),
    );
    await useCase.execute('u', 'c', {
      content,
      designVersionId: 'dv-1',
      designHtml: '<edited>{{content_body}}</edited>',
      saveAsCustomTemplate: true,
      customTemplateName: 'Saved',
    });
    expect(repo.attachCampaignMail).toHaveBeenLastCalledWith(
      {},
      {
        campaignId: 'c',
        userId: 'u',
        html: expect.stringContaining('<edited>'),
        content,
        designVersionId: 'dv-1',
        organizationDesignId: undefined,
        customTemplateId: undefined,
      },
    );
    expect(repo.createCustomTemplate).toHaveBeenCalledWith(
      {},
      {
        organizationId: 'org-1',
        name: 'Saved',
        language: 'vi',
        html: expect.stringContaining('<edited>'),
        content,
        designVersionId: 'dv-1',
        organizationDesignId: undefined,
        userId: 'u',
      },
    );
  });

  it('an organization design from another tenant is rejected', async () => {
    const repo = {
      getCampaignOrganization: jest
        .fn()
        .mockResolvedValue({ organization_id: 'org-1' }),
      findOrganizationDesign: jest.fn().mockResolvedValue({
        id: 'od-1',
        html: '<o>{{content_body}}</o>',
        organization_id: 'org-2',
      }),
      attachCampaignMail: jest.fn(),
    };
    await expect(
      build(repo).execute('u', 'c', {
        content: { subject: 'S', body: 'B', language: 'en' },
        organizationDesignId: 'od-1',
      }),
    ).rejects.toThrow(
      new NotFoundException('Organization mail design not found'),
    );
    expect(repo.attachCampaignMail).not.toHaveBeenCalled();
  });

  it('current() reads the campaign mail on the pool', async () => {
    const repo = {
      findCampaignMail: jest.fn().mockResolvedValue({ campaign_id: 'c' }),
    };
    await expect(build(repo).current('u', 'c')).resolves.toEqual({
      campaign_id: 'c',
    });
    expect(repo.findCampaignMail).toHaveBeenCalledWith('u', 'c');
  });
});
