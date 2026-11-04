import { MailAuthoringService } from './mail-authoring.service';

/** The facade only delegates; behaviour lives in application/authoring/*.use-case.spec.ts. */
describe('MailAuthoringService facade delegation', () => {
  const uc = (name: string) => ({
    execute: jest.fn().mockResolvedValue(name),
    adminDesigns: jest.fn().mockResolvedValue(`${name}:admin`),
    current: jest.fn().mockResolvedValue(`${name}:current`),
  });
  const library = uc('library');
  const designDraft = uc('designDraft');
  const nextDraft = uc('nextDraft');
  const draftUpdate = uc('draftUpdate');
  const release = uc('release');
  const organizationDesign = uc('organizationDesign');
  const customTemplate = uc('customTemplate');
  const customTemplateUpdate = uc('customTemplateUpdate');
  const campaignMail = uc('campaignMail');
  const service = new MailAuthoringService(
    library as never,
    designDraft as never,
    nextDraft as never,
    draftUpdate as never,
    release as never,
    organizationDesign as never,
    customTemplate as never,
    customTemplateUpdate as never,
    campaignMail as never,
  );

  it('delegates library and system design methods', async () => {
    const draftInput = {
      name: 'n',
      language: 'en' as const,
      html: '<div>{{content_body}}</div>',
      style: 's',
    };
    await expect(service.listLibrary('u')).resolves.toBe('library');
    await expect(service.listAdminDesigns()).resolves.toBe('library:admin');
    await expect(service.createDesignDraft('u', draftInput)).resolves.toBe(
      'designDraft',
    );
    await expect(service.createNextDraft('u', 'd')).resolves.toBe('nextDraft');
    await expect(service.updateDesignDraft('v', { name: 'x' })).resolves.toBe(
      'draftUpdate',
    );
    await expect(service.releaseDesign('v', 'admin')).resolves.toBe('release');
    expect(library.execute).toHaveBeenCalledWith('u');
    expect(designDraft.execute).toHaveBeenCalledWith('u', draftInput);
    expect(nextDraft.execute).toHaveBeenCalledWith('u', 'd');
    expect(draftUpdate.execute).toHaveBeenCalledWith('v', { name: 'x' });
    expect(release.execute).toHaveBeenCalledWith('v', 'admin');
  });

  it('delegates organization design, custom template and campaign mail methods', async () => {
    const content = { subject: 'S', body: 'B', language: 'en' as const };
    const orgInput = {
      organizationId: 'o',
      name: 'n',
      language: 'vi' as const,
      html: '<div>{{content_body}}</div>',
      style: 's',
      source: 'CUSTOM' as const,
    };
    const tplInput = { organizationId: 'o', name: 'n', content, html: '' };
    const attachInput = { content, designVersionId: 'dv' };
    await expect(service.createOrganizationDesign('u', orgInput)).resolves.toBe(
      'organizationDesign',
    );
    await expect(service.createCustomTemplate('u', tplInput)).resolves.toBe(
      'customTemplate',
    );
    await expect(
      service.updateCustomTemplate('u', 't', { name: 'x' }),
    ).resolves.toBe('customTemplateUpdate');
    await expect(
      service.attachCampaignMail('u', 'c', attachInput),
    ).resolves.toBe('campaignMail');
    await expect(service.getCampaignMail('u', 'c')).resolves.toBe(
      'campaignMail:current',
    );
    expect(organizationDesign.execute).toHaveBeenCalledWith('u', orgInput);
    expect(customTemplate.execute).toHaveBeenCalledWith('u', tplInput);
    expect(customTemplateUpdate.execute).toHaveBeenCalledWith('u', 't', {
      name: 'x',
    });
    expect(campaignMail.execute).toHaveBeenCalledWith('u', 'c', attachInput);
    expect(campaignMail.current).toHaveBeenCalledWith('u', 'c');
  });
});
