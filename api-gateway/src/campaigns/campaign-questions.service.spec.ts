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
});
