import { BadRequestException } from '@nestjs/common';
import { ReplaceCampaignQuestionsDto } from '../../dto';
import { ListCampaignQuestionsUseCase } from './list-campaign-questions.use-case';
import { ReplaceCampaignQuestionsUseCase } from './replace-campaign-questions.use-case';

describe('ReplaceCampaignQuestionsUseCase', () => {
  let useCase: ReplaceCampaignQuestionsUseCase;
  let tx: { execute: jest.Mock };
  let client: object;
  let campaignRepo: { findScoped: jest.Mock };
  let questionRepo: {
    hydrateEmptyAnswersFromBank: jest.Mock;
    listByCampaign: jest.Mock;
    findBankItemsByIds: jest.Mock;
    deleteByCampaign: jest.Mock;
    insert: jest.Mock;
  };

  const campaignId = '11111111-1111-1111-1111-111111111111';
  const userId = '22222222-2222-2222-2222-222222222222';
  const bankId = '33333333-3333-3333-3333-333333333333';

  beforeEach(() => {
    client = { tag: 'client' };
    tx = {
      execute: jest.fn(async (work: (c: object) => Promise<unknown>) =>
        work(client),
      ),
    };
    campaignRepo = {
      findScoped: jest
        .fn()
        .mockResolvedValue({ id: campaignId, status: 'draft' }),
    };
    questionRepo = {
      hydrateEmptyAnswersFromBank: jest.fn().mockResolvedValue(undefined),
      listByCampaign: jest.fn().mockResolvedValue([]),
      findBankItemsByIds: jest.fn().mockResolvedValue([
        {
          id: bankId,
          question_text_en: 'Bank question EN',
          question_text_vi: 'Câu hỏi ngân hàng',
          expected_answer_en: 'Bank sample answer EN',
          expected_answer_vi: 'Đáp án mẫu ngân hàng',
        },
      ]),
      deleteByCampaign: jest.fn().mockResolvedValue(undefined),
      insert: jest.fn().mockResolvedValue(undefined),
    };
    useCase = new ReplaceCampaignQuestionsUseCase(
      tx as any,
      campaignRepo as any,
      questionRepo as any,
      new ListCampaignQuestionsUseCase(
        campaignRepo as any,
        questionRepo as any,
      ),
    );
  });

  it('writes campaign expected_answer only — never mutates question_bank_items', async () => {
    const dto: ReplaceCampaignQuestionsDto = {
      questions: [
        {
          question_bank_item_id: bankId,
          question_text: 'Client-mutated question text (should be ignored)',
          expected_answer: 'Campaign override answer for eval',
          language: 'en',
          source: 'system',
          sort_order: 0,
        },
      ],
    };

    await useCase.execute(userId, campaignId, dto);

    // The bank is only read (findBankItemsByIds); the question repository
    // exposes no bank write, and the campaign rows are replaced in one tx.
    expect(questionRepo.findBankItemsByIds).toHaveBeenCalledWith([bankId]);
    expect(questionRepo.deleteByCampaign).toHaveBeenCalledWith(
      client,
      campaignId,
    );
    expect(questionRepo.insert).toHaveBeenCalledTimes(1);
    const [insertClient, input] = questionRepo.insert.mock.calls[0];
    expect(insertClient).toBe(client);
    expect(input.campaignId).toBe(campaignId);
    expect(input.questionBankItemId).toBe(bankId);
    expect(input.questionText).toBe('Bank question EN');
    expect(input.expectedAnswer).toBe('Campaign override answer for eval');
  });

  it('preserves usable campaign answer instead of overwriting with bank sample', async () => {
    const dto: ReplaceCampaignQuestionsDto = {
      questions: [
        {
          question_bank_item_id: bankId,
          question_text: 'ignored',
          expected_answer: 'Org-specific rubric: mention partitions',
          language: 'en',
          source: 'system',
          sort_order: 0,
        },
      ],
    };

    await useCase.execute(userId, campaignId, dto);

    const input = questionRepo.insert.mock.calls[0][1];
    expect(input.expectedAnswer).toBe(
      'Org-specific rubric: mention partitions',
    );
    expect(input.expectedAnswer).not.toBe('Bank sample answer EN');
  });

  it('copies the bank sample answer (vi) when the submitted answer is junk', async () => {
    await useCase.execute(userId, campaignId, {
      questions: [
        {
          question_bank_item_id: bankId,
          question_text: 'ignored',
          expected_answer: '$7a',
          language: 'vi',
          source: 'system',
          sort_order: 0,
        },
      ],
    });
    const input = questionRepo.insert.mock.calls[0][1];
    expect(input.questionText).toBe('Câu hỏi ngân hàng');
    expect(input.expectedAnswer).toBe('Đáp án mẫu ngân hàng');
  });

  it('-> 400 "Questions can only be edited for draft or published campaigns"', async () => {
    campaignRepo.findScoped.mockResolvedValue({
      id: campaignId,
      status: 'closed',
    });
    await expect(
      useCase.execute(userId, campaignId, { questions: [] }),
    ).rejects.toThrow(
      new BadRequestException(
        'Questions can only be edited for draft or published campaigns',
      ),
    );
    expect(tx.execute).not.toHaveBeenCalled();
  });

  it('-> 400 "At least one question is required"', async () => {
    await expect(
      useCase.execute(userId, campaignId, { questions: [] }),
    ).rejects.toThrow(
      new BadRequestException('At least one question is required'),
    );
    expect(tx.execute).not.toHaveBeenCalled();
  });

  it('re-reads the list (hydrate + list) after the tx committed', async () => {
    await useCase.execute(userId, campaignId, {
      questions: [
        {
          question_text: 'Custom',
          expected_answer: 'Custom answer',
          language: 'en',
          source: 'custom',
          sort_order: 0,
        } as never,
      ],
    });
    expect(questionRepo.findBankItemsByIds).not.toHaveBeenCalled();
    expect(tx.execute.mock.invocationCallOrder[0]).toBeLessThan(
      questionRepo.hydrateEmptyAnswersFromBank.mock.invocationCallOrder[0],
    );
    expect(questionRepo.listByCampaign).toHaveBeenCalledWith(campaignId);
  });
});
