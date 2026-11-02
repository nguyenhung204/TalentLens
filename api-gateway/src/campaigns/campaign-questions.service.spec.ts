import { CampaignQuestionsService } from './campaign-questions.service';
import { ReplaceCampaignQuestionsDto } from './dto';

describe('CampaignQuestionsService.replaceQuestions', () => {
  let service: CampaignQuestionsService;
  let tx: { execute: jest.Mock };
  let client: object;
  let campaignRepo: { findScopedOrFail: jest.Mock };
  let questionRepo: {
    hydrateEmptyAnswersFromBank: jest.Mock;
    listByCampaign: jest.Mock;
    findBankItemsByIds: jest.Mock;
    deleteByCampaign: jest.Mock;
    insert: jest.Mock;
  };
  let jdRepo: { findById: jest.Mock };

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
      findScopedOrFail: jest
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
    jdRepo = { findById: jest.fn() };
    service = new CampaignQuestionsService(
      tx as any,
      campaignRepo as any,
      questionRepo as any,
      jdRepo as any,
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

    await service.replaceQuestions(userId, campaignId, dto);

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

    await service.replaceQuestions(userId, campaignId, dto);

    const input = questionRepo.insert.mock.calls[0][1];
    expect(input.expectedAnswer).toBe(
      'Org-specific rubric: mention partitions',
    );
    expect(input.expectedAnswer).not.toBe('Bank sample answer EN');
  });

  describe('proposeCustomQuestions', () => {
    let mockRedis: { get: jest.Mock; pipeline: jest.Mock };

    beforeEach(() => {
      mockRedis = {
        get: jest.fn().mockResolvedValue('0'),
        pipeline: jest.fn().mockReturnValue({
          incr: jest.fn().mockReturnThis(),
          expire: jest.fn().mockReturnThis(),
          exec: jest.fn().mockResolvedValue([[null, 1]]),
        }),
      };
      service = new CampaignQuestionsService(
        tx as any,
        campaignRepo as any,
        questionRepo as any,
        jdRepo as any,
        mockRedis as any,
      );
    });

    it('proposes 3 tailored questions based on JD and enforces change limit', async () => {
      campaignRepo.findScopedOrFail.mockResolvedValue({
        id: campaignId,
        title: 'Senior Backend Go Developer',
        language_preference: 'vi',
        job_description_id: 'jd-123',
      });
      jdRepo.findById.mockResolvedValue({
        title: 'Senior Backend Go Developer',
        description_text:
          'Yêu cầu kinh nghiệm Golang, Microservices, Redis và Kafka.',
        competencies: ['Golang', 'Microservices', 'Redis', 'Kafka'],
      });

      const result = await service.proposeCustomQuestions(userId, campaignId);
      expect(result.questions).toHaveLength(3);
      expect(result.max_changes).toBe(3);
      expect(result.remaining_changes).toBe(2);
      expect(result.questions[0].question_text).toContain('Golang');
      expect(result.questions[0].expected_answer).toBeTruthy();
    });

    it('blocks proposal when remaining changes reach 0', async () => {
      mockRedis.get.mockResolvedValue('3');
      await expect(
        service.proposeCustomQuestions(userId, campaignId),
      ).rejects.toThrow('Bạn đã sử dụng hết số lần đổi câu hỏi');
    });

    it('returns correct remaining status', async () => {
      mockRedis.get.mockResolvedValue('1');
      const status = await service.getAiQuestionProposalsStatus(
        userId,
        campaignId,
      );
      expect(status.max_changes).toBe(3);
      expect(status.remaining_changes).toBe(2);
      expect(status.used).toBe(1);
    });
  });
});
