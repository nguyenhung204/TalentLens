import { ForbiddenException } from '@nestjs/common';
import { GetCampaignJdContextUseCase } from './get-campaign-jd-context.use-case';

describe('GetCampaignJdContextUseCase', () => {
  const userId = 'user-1';
  const fileId = 'file-1';

  function build(owner: string | null = userId) {
    const cvRepo = {
      getOwner: jest.fn().mockResolvedValue(owner),
      findCampaignJdContext: jest.fn(),
    };
    return { cvRepo, useCase: new GetCampaignJdContextUseCase(cvRepo as any) };
  }

  it('403s with the exact message when another user owns the CV', async () => {
    const { cvRepo, useCase } = build('someone-else');

    await expect(useCase.execute(userId, fileId)).rejects.toThrow(
      new ForbiddenException(
        'You do not have permission to access this CV document.',
      ),
    );
    expect(cvRepo.findCampaignJdContext).not.toHaveBeenCalled();
  });

  it('returns the empty context when the CV is not linked to a campaign', async () => {
    const { cvRepo, useCase } = build();
    cvRepo.findCampaignJdContext.mockResolvedValue(null);

    await expect(useCase.execute(userId, fileId)).resolves.toEqual({
      campaign_id: null,
      campaign_title: null,
      jd_id: null,
      jd_text: null,
      has_jd: false,
    });
    expect(cvRepo.findCampaignJdContext).toHaveBeenCalledWith(fileId);
  });

  it('trims jd text and flags has_jd', async () => {
    const { cvRepo, useCase } = build();
    cvRepo.findCampaignJdContext.mockResolvedValue({
      campaign_id: 'c-1',
      campaign_title: 'Backend',
      jd_id: 'jd-1',
      jd_text: '  Go developer  ',
    });

    await expect(useCase.execute(userId, fileId)).resolves.toEqual({
      campaign_id: 'c-1',
      campaign_title: 'Backend',
      jd_id: 'jd-1',
      jd_text: 'Go developer',
      has_jd: true,
    });
  });

  it('treats blank / missing jd text as no JD and nulls undefined fields', async () => {
    const { cvRepo, useCase } = build();
    cvRepo.findCampaignJdContext.mockResolvedValue({
      campaign_id: 'c-1',
      campaign_title: undefined,
      jd_id: null,
      jd_text: '   ',
    });

    await expect(useCase.execute(userId, fileId)).resolves.toEqual({
      campaign_id: 'c-1',
      campaign_title: null,
      jd_id: null,
      jd_text: null,
      has_jd: false,
    });
  });
});
