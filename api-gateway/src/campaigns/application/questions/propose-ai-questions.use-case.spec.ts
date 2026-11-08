import { HttpException, NotFoundException } from '@nestjs/common';
import { RedisProposalQuota } from '../../infrastructure/redis-proposal-quota';
import { ProposeAiQuestionsUseCase } from './propose-ai-questions.use-case';

describe('ProposeAiQuestionsUseCase', () => {
  let useCase: ProposeAiQuestionsUseCase;
  let campaignRepo: { findScoped: jest.Mock };
  let jdRepo: { findById: jest.Mock };
  let mockRedis: { get: jest.Mock; pipeline: jest.Mock };

  const campaignId = '11111111-1111-1111-1111-111111111111';
  const userId = '22222222-2222-2222-2222-222222222222';

  beforeEach(() => {
    campaignRepo = {
      findScoped: jest.fn().mockResolvedValue({
        id: campaignId,
        title: 'Senior Backend Go Developer',
        language_preference: 'vi',
        job_description_id: 'jd-123',
      }),
    };
    jdRepo = {
      findById: jest.fn().mockResolvedValue({
        title: 'Senior Backend Go Developer',
        description_text:
          'Yêu cầu kinh nghiệm Golang, Microservices, Redis và Kafka.',
        competencies: ['Golang', 'Microservices', 'Redis', 'Kafka'],
      }),
    };
    mockRedis = {
      get: jest.fn().mockResolvedValue('0'),
      pipeline: jest.fn().mockReturnValue({
        incr: jest.fn().mockReturnThis(),
        expire: jest.fn().mockReturnThis(),
        exec: jest.fn().mockResolvedValue([[null, 1]]),
      }),
    };
    useCase = new ProposeAiQuestionsUseCase(
      campaignRepo as any,
      jdRepo as any,
      new RedisProposalQuota(mockRedis as any),
    );
  });

  it('proposes 3 tailored questions based on JD and enforces change limit', async () => {
    const result = await useCase.execute(userId, campaignId);
    expect(result.questions).toHaveLength(3);
    expect(result.max_changes).toBe(3);
    expect(result.remaining_changes).toBe(2);
    expect(result.questions[0].question_text).toContain('Golang');
    expect(result.questions[0].expected_answer).toBeTruthy();
  });

  it('asks the AI service in the campaign language and varies the focus', async () => {
    const grpc = {
      callGenerateQuestion: jest.fn().mockImplementation(async (req: any) => ({
        questionText: `Câu hỏi về ${req.competencies[0]}`,
        expectedConcepts: ['a'],
      })),
    };
    const uc = new ProposeAiQuestionsUseCase(
      campaignRepo as any,
      jdRepo as any,
      new RedisProposalQuota(mockRedis as any),
      grpc as any,
    );
    const result = await uc.execute(userId, campaignId);
    const calls = grpc.callGenerateQuestion.mock.calls;
    expect(calls).toHaveLength(3);
    for (const [, opts] of calls) {
      expect(opts.metadata.get('x-language-preference')).toEqual(['vi']);
    }
    expect(new Set(calls.map(([r]: any[]) => r.competencies[0])).size).toBe(3);
    expect(new Set(result.questions.map((q) => q.question_text)).size).toBe(3);
  });

  it('replaces duplicated AI questions with the template set', async () => {
    const grpc = {
      callGenerateQuestion: jest
        .fn()
        .mockResolvedValue({ questionText: 'Cùng một câu hỏi?' }),
    };
    const uc = new ProposeAiQuestionsUseCase(
      campaignRepo as any,
      jdRepo as any,
      new RedisProposalQuota(mockRedis as any),
      grpc as any,
    );
    const result = await uc.execute(userId, campaignId);
    expect(new Set(result.questions.map((q) => q.question_text)).size).toBe(3);
    expect(result.questions[0].question_text).toContain('Golang');
  });

  it('blocks proposal when remaining changes reach 0', async () => {
    mockRedis.get.mockResolvedValue('3');
    await expect(useCase.execute(userId, campaignId)).rejects.toThrow(
      'Bạn đã sử dụng hết số lần đổi câu hỏi',
    );
  });

  it('blocks with HTTP 429 and does not consume the quota', async () => {
    mockRedis.get.mockResolvedValue('3');
    const err = await useCase.execute(userId, campaignId).catch((e) => e);
    expect(err).toBeInstanceOf(HttpException);
    expect((err as HttpException).getStatus()).toBe(429);
    expect(mockRedis.pipeline).not.toHaveBeenCalled();
  });

  it('-> 404 "Campaign not found" before reading the quota', async () => {
    campaignRepo.findScoped.mockResolvedValue(null);
    await expect(useCase.execute(userId, campaignId)).rejects.toThrow(
      new NotFoundException('Campaign not found'),
    );
    expect(mockRedis.get).not.toHaveBeenCalled();
  });

  it('increments the quota only after the questions were generated', async () => {
    const quota = {
      used: jest.fn().mockResolvedValue(1),
      increment: jest.fn().mockResolvedValue(2),
    };
    const grpc = {
      callGenerateQuestion: jest.fn().mockRejectedValue(new Error('down')),
    };
    const uc = new ProposeAiQuestionsUseCase(
      campaignRepo as any,
      jdRepo as any,
      quota,
      grpc as any,
    );
    const result = await uc.execute(userId, campaignId);
    expect(result.remaining_changes).toBe(1);
    expect(quota.increment).toHaveBeenCalledWith(userId, campaignId);
    expect(grpc.callGenerateQuestion.mock.invocationCallOrder[0]).toBeLessThan(
      quota.increment.mock.invocationCallOrder[0],
    );
  });

  it('falls back to the campaign title (en) when there is no JD', async () => {
    campaignRepo.findScoped.mockResolvedValue({
      id: campaignId,
      title: 'Data Engineer',
      language_preference: 'en',
      job_description_id: null,
    });
    const result = await useCase.execute(userId, campaignId);
    expect(jdRepo.findById).not.toHaveBeenCalled();
    expect(result.questions[0].question_text).toContain('Data Engineer');
  });
});
