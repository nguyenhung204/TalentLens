import { NotFoundException } from '@nestjs/common';
import { MatchAgainstCampaignJdUseCase } from './match-against-campaign-jd.use-case';

describe('MatchAgainstCampaignJdUseCase', () => {
  const userId = 'user-1';
  const fileId = 'file-1';

  function build(jdText: string | null) {
    const getCampaignJdContext = {
      execute: jest.fn().mockResolvedValue({
        campaign_id: 'c-1',
        campaign_title: 'Backend',
        jd_id: jdText ? 'jd-1' : null,
        jd_text: jdText,
        has_jd: Boolean(jdText),
      }),
    };
    const matchByJdText = {
      execute: jest.fn().mockResolvedValue({
        message: 'JD match analysis triggered.',
        mode: 'by_jd_text',
        jdTextLength: jdText?.length ?? 0,
      }),
    };
    const useCase = new MatchAgainstCampaignJdUseCase(
      getCampaignJdContext as any,
      matchByJdText as any,
    );
    return { getCampaignJdContext, matchByJdText, useCase };
  }

  it('404s with the exact message when no JD is linked', async () => {
    const { useCase, matchByJdText } = build(null);

    await expect(useCase.execute(userId, fileId)).rejects.toThrow(
      new NotFoundException(
        'No job description is linked to this CV via a campaign.',
      ),
    );
    expect(matchByJdText.execute).not.toHaveBeenCalled();
  });

  it('matches with the campaign JD text and requested language', async () => {
    const { useCase, getCampaignJdContext, matchByJdText } =
      build('Go developer');

    await expect(useCase.execute(userId, fileId, 'vi')).resolves.toEqual({
      message: 'JD match analysis triggered.',
      mode: 'by_jd_text',
      jdTextLength: 'Go developer'.length,
    });
    expect(getCampaignJdContext.execute).toHaveBeenCalledWith(userId, fileId);
    expect(matchByJdText.execute).toHaveBeenCalledWith(
      userId,
      fileId,
      'Go developer',
      'vi',
    );
  });

  it('defaults language to en', async () => {
    const { useCase, matchByJdText } = build('Go developer');

    await useCase.execute(userId, fileId);

    expect(matchByJdText.execute).toHaveBeenCalledWith(
      userId,
      fileId,
      'Go developer',
      'en',
    );
  });
});
