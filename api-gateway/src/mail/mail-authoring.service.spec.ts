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

describe('MailAuthoringService.releaseDesign', () => {
  it('audits the release inside the same transaction', async () => {
    const client = { tag: 'tx-client' };
    const released = {
      id: 'version-1',
      design_id: 'design-1',
      design_name: 'Thanh lịch',
      version_number: 2,
      style: 'classic',
      language: 'vi',
    };
    const repository = {
      releaseVersion: jest.fn().mockResolvedValue(released),
    };
    const transaction = {
      execute: jest.fn((callback: (c: unknown) => unknown) => callback(client)),
    };
    const audit = { record: jest.fn().mockResolvedValue(undefined) };
    const service = new MailAuthoringService(
      transaction as never,
      repository as never,
      audit as never,
    );

    await expect(service.releaseDesign('version-1', 'admin-1')).resolves.toBe(
      released,
    );
    expect(audit.record).toHaveBeenCalledWith(
      expect.objectContaining({
        actorUserId: 'admin-1',
        action: 'mail_design.release',
        entityType: 'mail_design_version',
        entityId: 'version-1',
      }),
      client,
    );
  });

  it('does not audit a release that changed nothing', async () => {
    const repository = { releaseVersion: jest.fn().mockResolvedValue(null) };
    const transaction = {
      execute: jest.fn((callback: (c: unknown) => unknown) => callback({})),
    };
    const audit = { record: jest.fn() };
    const service = new MailAuthoringService(
      transaction as never,
      repository as never,
      audit as never,
    );

    await expect(service.releaseDesign('version-1', 'admin-1')).rejects.toThrow(
      'Only a draft mail design can be released',
    );
    expect(audit.record).not.toHaveBeenCalled();
  });
});
