import { HttpException, HttpStatus } from '@nestjs/common';
import {
  MailAiService,
  MAIL_CONTENT_AI_LIMIT,
  MAIL_DESIGN_AI_LIMIT,
} from './mail-ai.service';

describe('MailAiService rate limits and quota', () => {
  let service: MailAiService;
  let mockGrpc: {
    callGenerateMailContent: jest.Mock;
    callGenerateMailDesign: jest.Mock;
  };
  let mockRepo: {
    isOrganizationMember: jest.Mock;
    getCampaignAiContext: jest.Mock;
  };
  let mockAuthoring: { createOrganizationDesign: jest.Mock };
  let mockRedis: { get: jest.Mock; pipeline: jest.Mock };

  const userId = 'user-test-123';
  const orgId = 'org-test-456';

  beforeEach(() => {
    mockGrpc = {
      callGenerateMailContent: jest.fn().mockResolvedValue({
        subject: 'Generated Subject',
        body: 'Generated Body',
      }),
      callGenerateMailDesign: jest.fn().mockResolvedValue({
        html: '<div>{{content_body}}</div>',
        style: 'modern',
      }),
    };
    mockRepo = {
      isOrganizationMember: jest.fn().mockResolvedValue(true),
      getCampaignAiContext: jest.fn().mockResolvedValue({
        title: 'Software Engineer',
        organization_name: 'Acme Corp',
      }),
    };
    mockAuthoring = {
      createOrganizationDesign: jest.fn().mockResolvedValue({
        id: 'design-123',
        name: 'My AI Design',
        html: '<div>{{content_body}}</div>',
      }),
    };
    mockRedis = {
      get: jest.fn().mockResolvedValue(null),
      pipeline: jest.fn().mockReturnValue({
        incr: jest.fn().mockReturnThis(),
        expire: jest.fn().mockReturnThis(),
        exec: jest.fn().mockResolvedValue([[null, 1]]),
      }),
    };

    service = new MailAiService(
      mockGrpc as any,
      mockRepo as any,
      mockAuthoring as any,
      mockRedis as any,
    );
  });

  it('reports full quota initially', async () => {
    const quota = await service.getAiQuota(userId);
    expect(quota.content.limit).toBe(MAIL_CONTENT_AI_LIMIT);
    expect(quota.content.remaining).toBe(MAIL_CONTENT_AI_LIMIT);
    expect(quota.design.limit).toBe(MAIL_DESIGN_AI_LIMIT);
    expect(quota.design.remaining).toBe(MAIL_DESIGN_AI_LIMIT);
  });

  it('decrements content quota on successful generation', async () => {
    const result = await service.generateContent(userId, {
      action: 'generate',
      instruction: 'Write an invite email',
      language: 'vi',
    });

    expect(result.subject).toBe('Generated Subject');
    expect(result.remaining).toBe(MAIL_CONTENT_AI_LIMIT - 1);
    expect(mockGrpc.callGenerateMailContent).toHaveBeenCalled();
  });

  it('blocks content generation when quota exhausted', async () => {
    mockRedis.get.mockResolvedValue(String(MAIL_CONTENT_AI_LIMIT));

    await expect(
      service.generateContent(userId, {
        action: 'generate',
        instruction: 'Write an invite email',
        language: 'vi',
      }),
    ).rejects.toThrow(HttpException);

    try {
      await service.generateContent(userId, {
        action: 'generate',
        instruction: 'Write an invite email',
        language: 'vi',
      });
    } catch (err) {
      expect((err as HttpException).getStatus()).toBe(
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }
  });

  it('decrements design quota on successful design generation', async () => {
    const result = await service.generateDesign(userId, {
      organization_id: orgId,
      name: 'Design Alpha',
      prompt: 'Minimalist tech newsletter layout',
      language: 'en',
    });

    expect(result.id).toBe('design-123');
    expect(result.remaining).toBe(MAIL_DESIGN_AI_LIMIT - 1);
    expect(mockGrpc.callGenerateMailDesign).toHaveBeenCalled();
  });

  it('blocks design generation when design quota exhausted', async () => {
    mockRedis.get.mockResolvedValue(String(MAIL_DESIGN_AI_LIMIT));

    await expect(
      service.generateDesign(userId, {
        organization_id: orgId,
        name: 'Design Alpha',
        prompt: 'Minimalist tech newsletter layout',
        language: 'en',
      }),
    ).rejects.toThrow(HttpException);

    try {
      await service.generateDesign(userId, {
        organization_id: orgId,
        name: 'Design Alpha',
        prompt: 'Minimalist tech newsletter layout',
        language: 'en',
      });
    } catch (err) {
      expect((err as HttpException).getStatus()).toBe(
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }
  });
});
