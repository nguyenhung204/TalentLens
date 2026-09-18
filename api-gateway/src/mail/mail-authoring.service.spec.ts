import { MailAuthoringService } from './mail-authoring.service';

describe('MailAuthoringService.attachCampaignMail', () => {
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
    const transaction = {
      execute: jest.fn((callback: (client: unknown) => unknown) =>
        callback({}),
      ),
    };
    const service = new MailAuthoringService(
      transaction as never,
      repository as never,
    );

    await service.attachCampaignMail('user-1', 'campaign-1', {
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
});
