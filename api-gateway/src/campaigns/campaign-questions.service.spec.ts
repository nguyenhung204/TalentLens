import {
  AI_PROPOSAL_TTL_SECONDS,
  CampaignQuestionsService,
  MAX_AI_QUESTION_PROPOSALS,
} from './campaign-questions.service';

/**
 * CampaignQuestionsService is a facade over five use-cases. The behaviour
 * tests (replaceQuestions / proposeCustomQuestions / status) moved to
 * application/questions/*.use-case.spec.ts with the same assertions.
 */
function build() {
  const uc = () => ({ execute: jest.fn().mockResolvedValue('result') });
  const list = uc();
  const replace = uc();
  const recommend = uc();
  const propose = uc();
  const status = uc();
  const service = new CampaignQuestionsService(
    list as never,
    replace as never,
    recommend as never,
    propose as never,
    status as never,
  );
  return { service, list, replace, recommend, propose, status };
}

describe('CampaignQuestionsService (facade)', () => {
  it('keeps the legacy exports', () => {
    expect(MAX_AI_QUESTION_PROPOSALS).toBe(3);
    expect(AI_PROPOSAL_TTL_SECONDS).toBe(86400);
  });

  it('listQuestions -> ListCampaignQuestionsUseCase', async () => {
    const { service, list } = build();
    await expect(service.listQuestions('u', 'c')).resolves.toBe('result');
    expect(list.execute).toHaveBeenCalledWith('u', 'c');
  });

  it('replaceQuestions -> ReplaceCampaignQuestionsUseCase', async () => {
    const { service, replace } = build();
    const dto = { questions: [] };
    await expect(service.replaceQuestions('u', 'c', dto)).resolves.toBe(
      'result',
    );
    expect(replace.execute).toHaveBeenCalledWith('u', 'c', dto);
  });

  it('recommendQuestions -> RecommendCampaignQuestionsUseCase (limit defaults to 20)', async () => {
    const { service, recommend } = build();
    await service.recommendQuestions('u', 'c', 5);
    expect(recommend.execute).toHaveBeenCalledWith('u', 'c', 5);
    await service.recommendQuestions('u', 'c');
    expect(recommend.execute).toHaveBeenLastCalledWith('u', 'c', 20);
  });

  it('proposeCustomQuestions -> ProposeAiQuestionsUseCase', async () => {
    const { service, propose } = build();
    await expect(service.proposeCustomQuestions('u', 'c')).resolves.toBe(
      'result',
    );
    expect(propose.execute).toHaveBeenCalledWith('u', 'c');
  });

  it('getAiQuestionProposalsStatus -> GetAiProposalStatusUseCase', async () => {
    const { service, status } = build();
    await expect(service.getAiQuestionProposalsStatus('u', 'c')).resolves.toBe(
      'result',
    );
    expect(status.execute).toHaveBeenCalledWith('u', 'c');
  });
});
