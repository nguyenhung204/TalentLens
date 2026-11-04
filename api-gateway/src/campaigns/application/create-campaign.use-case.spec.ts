import { ForbiddenException } from '@nestjs/common';
import { CreateCampaignUseCase } from './create-campaign.use-case';

const USER = 'user-1';
const ORG = 'org-1';
const CAMPAIGN = 'campaign-1';
const JD = 'jd-1';

function build(opts: { member?: boolean } = {}) {
  const campaignRepo = {
    isOrgMember: jest.fn().mockResolvedValue(opts.member ?? true),
    create: jest.fn().mockResolvedValue({ id: CAMPAIGN }),
  };
  const jdService = {
    createJobDescription: jest.fn().mockResolvedValue({ id: JD }),
  };
  const useCase = new CreateCampaignUseCase(
    campaignRepo as never,
    jdService as never,
  );
  return { useCase, campaignRepo, jdService };
}

describe('CreateCampaignUseCase', () => {
  it('create -> 403 "Organization access denied" for a non-member', async () => {
    const { useCase, campaignRepo } = build({ member: false });
    await expect(
      useCase.execute(USER, {
        organization_id: ORG,
        title: 'T',
        language_preference: 'en',
      } as never),
    ).rejects.toThrow(new ForbiddenException('Organization access denied'));
    expect(campaignRepo.create).not.toHaveBeenCalled();
  });

  it('create maps the DTO onto the repository input', async () => {
    const { useCase, campaignRepo } = build();
    const result = await useCase.execute(USER, {
      organization_id: ORG,
      title: 'T',
      job_description_id: JD,
      language_preference: 'vi',
      expires_at: '2030-01-01T00:00:00.000Z',
      screen_record_optional: true,
    } as never);
    expect(result).toEqual({ id: CAMPAIGN });
    expect(campaignRepo.isOrgMember).toHaveBeenCalledWith(USER, ORG);
    expect(campaignRepo.create).toHaveBeenCalledWith({
      organizationId: ORG,
      title: 'T',
      jobDescriptionId: JD,
      languagePreference: 'vi',
      expiresAt: '2030-01-01T00:00:00.000Z',
      screenRecordOptional: true,
      createdBy: USER,
    });
  });

  it('createWithJd creates the JD first (no transaction), then the campaign linked to it', async () => {
    const { useCase, campaignRepo, jdService } = build();
    await useCase.executeWithJd(USER, {
      organization_id: ORG,
      title: 'T',
      jd_text: 'JD body',
      language_preference: 'en',
    } as never);
    expect(jdService.createJobDescription).toHaveBeenCalledWith(USER, {
      title: 'T',
      description_text: 'JD body',
    });
    expect(
      jdService.createJobDescription.mock.invocationCallOrder[0],
    ).toBeLessThan(campaignRepo.create.mock.invocationCallOrder[0]);
    expect(campaignRepo.create).toHaveBeenCalledWith(
      expect.objectContaining({ jobDescriptionId: JD, title: 'T' }),
    );
  });

  it('createWithJd still creates the JD before the membership check fails with 403', async () => {
    const { useCase, jdService } = build({ member: false });
    await expect(
      useCase.executeWithJd(USER, {
        organization_id: ORG,
        title: 'T',
        jd_text: 'JD body',
        language_preference: 'en',
      } as never),
    ).rejects.toThrow(new ForbiddenException('Organization access denied'));
    expect(jdService.createJobDescription).toHaveBeenCalledTimes(1);
  });
});
