import { CampaignQuestionsService } from './campaign-questions.service';
import { ReplaceCampaignQuestionsDto } from './dto';

describe('CampaignQuestionsService.replaceQuestions', () => {
  let service: CampaignQuestionsService;
  let mockPool: { query: jest.Mock; getClient: jest.Mock };
  let mockClient: { query: jest.Mock; release: jest.Mock };
  let sqlLog: string[];

  const campaignId = '11111111-1111-1111-1111-111111111111';
  const userId = '22222222-2222-2222-2222-222222222222';
  const bankId = '33333333-3333-3333-3333-333333333333';

  beforeEach(() => {
    sqlLog = [];
    mockClient = {
      query: jest.fn(async (sql: string, params?: unknown[]) => {
        sqlLog.push(String(sql));
        if (String(sql).includes('INSERT INTO campaign_questions')) {
          return { rows: [] };
        }
        return { rows: [] };
      }),
      release: jest.fn(),
    };
    mockPool = {
      query: jest.fn(async (sql: string) => {
        sqlLog.push(String(sql));
        if (String(sql).includes('FROM campaigns')) {
          return { rows: [{ id: campaignId, status: 'draft' }] };
        }
        if (String(sql).includes('FROM question_bank_items')) {
          return {
            rows: [
              {
                id: bankId,
                question_text_en: 'Bank question EN',
                question_text_vi: 'Câu hỏi ngân hàng',
                expected_answer_en: 'Bank sample answer EN',
                expected_answer_vi: 'Đáp án mẫu ngân hàng',
              },
            ],
          };
        }
        if (String(sql).includes('FROM campaign_questions')) {
          return { rows: [] };
        }
        if (String(sql).includes('UPDATE campaign_questions')) {
          return { rows: [] };
        }
        return { rows: [] };
      }),
      getClient: jest.fn(async () => mockClient),
    };
    service = new CampaignQuestionsService(mockPool as any);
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

    // Reads / joins against the bank are fine; never write the bank table.
    const mutatingBank = sqlLog.some((sql) =>
      /\b(UPDATE|INSERT\s+INTO|DELETE\s+FROM)\s+question_bank_items\b/i.test(
        sql,
      ),
    );
    expect(mutatingBank).toBe(false);

    const insertCall = mockClient.query.mock.calls.find((c) =>
      String(c[0]).includes('INSERT INTO campaign_questions'),
    );
    expect(insertCall).toBeTruthy();
    const params = insertCall![1] as unknown[];
    // campaign_id, bank_id, question_text, expected_answer, ...
    expect(params[2]).toBe('Bank question EN');
    expect(params[3]).toBe('Campaign override answer for eval');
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

    const insertCall = mockClient.query.mock.calls.find((c) =>
      String(c[0]).includes('INSERT INTO campaign_questions'),
    );
    const params = insertCall![1] as unknown[];
    expect(params[3]).toBe('Org-specific rubric: mention partitions');
    expect(params[3]).not.toBe('Bank sample answer EN');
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
      service = new CampaignQuestionsService(mockPool as any, mockRedis as any);
    });

    it('proposes 3 tailored questions based on JD and enforces change limit', async () => {
      mockPool.query.mockImplementation(async (sql: string) => {
        if (String(sql).includes('FROM campaigns')) {
          return {
            rows: [
              {
                id: campaignId,
                title: 'Senior Backend Go Developer',
                language_preference: 'vi',
                job_description_id: 'jd-123',
              },
            ],
          };
        }
        if (String(sql).includes('FROM job_descriptions')) {
          return {
            rows: [
              {
                title: 'Senior Backend Go Developer',
                description_text:
                  'Yêu cầu kinh nghiệm Golang, Microservices, Redis và Kafka.',
                competencies: ['Golang', 'Microservices', 'Redis', 'Kafka'],
              },
            ],
          };
        }
        return { rows: [] };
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
