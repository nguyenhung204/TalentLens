import { NotFoundException } from '@nestjs/common';
import { RecommendCampaignQuestionsUseCase } from './recommend-campaign-questions.use-case';

const USER = 'user-1';
const CAMPAIGN = 'campaign-1';
const JD = 'jd-1';

function bankRow(id: string, text: string) {
  return {
    id,
    question_text_en: text,
    question_text_vi: null,
    expected_answer_en: 'answer',
    expected_answer_vi: null,
    topic: 'backend',
    difficulty: 'medium',
    tags: ['backend'],
    source: 'system',
    created_at: new Date(),
  };
}

function build(
  opts: { campaign?: unknown; jd?: unknown; rows?: unknown[] } = {},
) {
  const campaignRepo = {
    findScoped: jest
      .fn()
      .mockResolvedValue(
        opts.campaign === undefined
          ? { id: CAMPAIGN, title: 'Backend', job_description_id: JD }
          : opts.campaign,
      ),
  };
  const jdRepo = {
    findById: jest.fn().mockResolvedValue(
      opts.jd === undefined
        ? {
            id: JD,
            title: 'Backend Engineer',
            description_text: 'Node.js and PostgreSQL',
            competencies: ['Node.js', 'PostgreSQL'],
          }
        : opts.jd,
    ),
  };
  const questionRepo = {
    findSystemBankByTags: jest.fn().mockResolvedValue(opts.rows ?? []),
    findSystemBankSample: jest
      .fn()
      .mockResolvedValue([bankRow('q-fallback', 'Fallback question')]),
  };
  const useCase = new RecommendCampaignQuestionsUseCase(
    campaignRepo as never,
    questionRepo as never,
    jdRepo as never,
  );
  return { useCase, campaignRepo, jdRepo, questionRepo };
}

describe('RecommendCampaignQuestionsUseCase', () => {
  it('-> 404 "Campaign not found"', async () => {
    const { useCase } = build({ campaign: null });
    await expect(useCase.execute(USER, CAMPAIGN)).rejects.toThrow(
      new NotFoundException('Campaign not found'),
    );
  });

  it('returns the empty response (clamped limit) when no JD is linked', async () => {
    const { useCase, jdRepo } = build({
      campaign: { id: CAMPAIGN, title: 'T', job_description_id: null },
    });
    const res = await useCase.execute(USER, CAMPAIGN, 500);
    expect(res.recommended).toEqual([]);
    expect(res.meta.limit).toBe(100);
    expect(jdRepo.findById).not.toHaveBeenCalled();
  });

  it('returns the empty response when the JD row is gone', async () => {
    const { useCase, questionRepo } = build({ jd: null });
    const res = await useCase.execute(USER, CAMPAIGN, 0);
    expect(res.recommended).toEqual([]);
    expect(res.meta.limit).toBe(20);
    expect(questionRepo.findSystemBankByTags).not.toHaveBeenCalled();
  });

  it('falls back to the capped system sample when the tag prefilter is empty', async () => {
    const { useCase, questionRepo } = build({ rows: [] });
    const res = await useCase.execute(USER, CAMPAIGN, 5);
    expect(questionRepo.findSystemBankByTags).toHaveBeenCalledTimes(1);
    expect(questionRepo.findSystemBankSample).toHaveBeenCalledTimes(1);
    expect(res.meta.limit).toBe(5);
    expect(res.recommended.map((q) => q.id)).toEqual(['q-fallback']);
  });

  it('ranks the prefiltered rows without touching the sample fallback', async () => {
    const { useCase, questionRepo } = build({
      rows: [bankRow('q-1', 'Explain PostgreSQL indexes')],
    });
    const res = await useCase.execute(USER, CAMPAIGN, 10);
    expect(questionRepo.findSystemBankSample).not.toHaveBeenCalled();
    expect(res.recommended.map((q) => q.id)).toEqual(['q-1']);
  });
});
