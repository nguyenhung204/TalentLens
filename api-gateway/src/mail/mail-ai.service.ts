import {
  BadGatewayException,
  HttpException,
  HttpStatus,
  Inject,
  Injectable,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import Redis from 'ioredis';
import { REDIS_CLIENT } from '../common/redis';
import { GrpcClientService } from '../grpc-client';
import { MailAuthoringRepository } from '../database/repositories/mail-authoring.repository';
import { sanitizeMailDesignHtml, validateMailText } from './html-sanitizer';
import { MailAuthoringService } from './mail-authoring.service';
import type {
  GenerateMailContentDto,
  GenerateMailDesignDto,
} from './mail-authoring.dto';

const AI_TIMEOUT_MS = 12_000;

export const MAIL_CONTENT_AI_LIMIT = 10;
export const MAIL_DESIGN_AI_LIMIT = 5;
export const MAIL_AI_WINDOW_SECONDS = 600; // 10 minutes

export interface MailAiQuota {
  content: {
    limit: number;
    used: number;
    remaining: number;
    windowSeconds: number;
  };
  design: {
    limit: number;
    used: number;
    remaining: number;
    windowSeconds: number;
  };
}

/** API-facing orchestration only: context is selected server-side and AI cannot write entities. */
@Injectable()
export class MailAiService {
  constructor(
    private readonly grpc: GrpcClientService,
    private readonly repository: MailAuthoringRepository,
    private readonly authoring: MailAuthoringService,
    @Optional() @Inject(REDIS_CLIENT) private readonly redis?: Redis,
  ) {}

  async getAiQuota(userId: string): Promise<MailAiQuota> {
    const [contentUsed, designUsed] = await Promise.all([
      this.getUsage(userId, 'content'),
      this.getUsage(userId, 'design'),
    ]);
    return {
      content: {
        limit: MAIL_CONTENT_AI_LIMIT,
        used: contentUsed,
        remaining: Math.max(0, MAIL_CONTENT_AI_LIMIT - contentUsed),
        windowSeconds: MAIL_AI_WINDOW_SECONDS,
      },
      design: {
        limit: MAIL_DESIGN_AI_LIMIT,
        used: designUsed,
        remaining: Math.max(0, MAIL_DESIGN_AI_LIMIT - designUsed),
        windowSeconds: MAIL_AI_WINDOW_SECONDS,
      },
    };
  }

  private async getUsage(
    userId: string,
    type: 'content' | 'design',
  ): Promise<number> {
    if (!this.redis) return 0;
    try {
      const key = `mail_ai_quota:${userId}:${type}`;
      const val = await this.redis.get(key);
      return val ? parseInt(val, 10) : 0;
    } catch {
      return 0;
    }
  }

  private async checkAndIncrementQuota(
    userId: string,
    type: 'content' | 'design',
  ): Promise<number> {
    const limit =
      type === 'content' ? MAIL_CONTENT_AI_LIMIT : MAIL_DESIGN_AI_LIMIT;
    if (!this.redis) return limit - 1;
    const key = `mail_ai_quota:${userId}:${type}`;
    const current = await this.getUsage(userId, type);
    if (current >= limit) {
      const typeLabel =
        type === 'content' ? 'tạo/chỉnh sửa nội dung' : 'tạo mẫu thiết kế';
      throw new HttpException(
        {
          statusCode: HttpStatus.TOO_MANY_REQUESTS,
          message: `Bạn đã đạt giới hạn ${typeLabel} email bằng AI (tối đa ${limit} lần trong 10 phút). Vui lòng thử lại sau.`,
        },
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }
    try {
      const pipeline = this.redis.pipeline();
      pipeline.incr(key);
      if (current === 0) {
        pipeline.expire(key, MAIL_AI_WINDOW_SECONDS);
      }
      await pipeline.exec();
    } catch {
      // Redis error fail-open for quota increment
    }
    return Math.max(0, limit - (current + 1));
  }

  async generateContent(userId: string, dto: GenerateMailContentDto) {
    const isNewContent = dto.action === 'generate';
    const subject =
      !isNewContent && dto.subject?.trim()
        ? dto.subject.trim()
        : dto.language === 'vi'
          ? 'Thư mời phỏng vấn {{campaign_title}}'
          : 'Interview invitation for {{campaign_title}}';
    const body =
      !isNewContent && dto.body?.trim()
        ? dto.body.trim()
        : dto.language === 'vi'
          ? 'Chào {{candidate_name}},\n\n{{organization_name}} trân trọng mời bạn tham gia phỏng vấn cho vị trí {{campaign_title}}.\n\nNhấn vào link bên dưới để bắt đầu phỏng vấn:\n{{interview_url}}\n\nTrân trọng,\n{{recruiter_name}}'
          : 'Hello {{candidate_name}},\n\n{{organization_name}} would like to invite you to interview for the {{campaign_title}} position.\n\nStart your interview here:\n{{interview_url}}\n\nBest regards,\n{{recruiter_name}}';
    if (!isNewContent || dto.subject?.trim())
      validateMailText(subject, 'Subject', 998);
    if (!isNewContent || dto.body?.trim())
      validateMailText(body, 'Body', 100_000);
    const instruction = validateMailText(dto.instruction, 'Instruction', 2_000);
    // This intentionally stays small. Campaign details are authorization-bound
    // context, never an object the browser can arbitrarily construct.
    const campaignContext = dto.campaign_id
      ? await this.campaignContext(userId, dto.campaign_id)
      : '';
    const remaining = await this.checkAndIncrementQuota(userId, 'content');
    try {
      const proposal = await this.grpc.callGenerateMailContent(
        {
          action: dto.action,
          instruction,
          subject,
          body,
          language: dto.language,
          campaignContext,
        },
        { deadlineMs: AI_TIMEOUT_MS },
      );
      if (!proposal.subject?.trim() || !proposal.body?.trim())
        throw new Error('AI returned an empty proposal');
      return {
        subject: validateMailText(proposal.subject, 'AI subject', 998),
        body: validateMailText(proposal.body, 'AI body', 100_000),
        remaining,
      };
    } catch (error) {
      // The caller still has its local draft; a failed proposal is never an update.
      throw new BadGatewayException(
        error instanceof Error
          ? `AI could not update this content: ${error.message}`
          : 'AI could not update this content',
      );
    }
  }

  async generateDesign(userId: string, dto: GenerateMailDesignDto) {
    if (
      !(await this.repository.isOrganizationMember(userId, dto.organization_id))
    )
      throw new NotFoundException('Organization not found');
    const remaining = await this.checkAndIncrementQuota(userId, 'design');
    const prompt = validateMailText(dto.prompt, 'Prompt', 2_000);
    try {
      const result = await this.grpc.callGenerateMailDesign(
        { prompt, language: dto.language },
        { deadlineMs: AI_TIMEOUT_MS },
      );
      const design = await this.authoring.createOrganizationDesign(userId, {
        organizationId: dto.organization_id,
        name: dto.name,
        language: dto.language,
        html: sanitizeMailDesignHtml(result.html),
        style: result.style || 'custom',
        source: 'AI_GENERATED',
      });
      return {
        ...design,
        remaining,
      };
    } catch (error) {
      throw new BadGatewayException(
        error instanceof Error
          ? `AI could not create this design: ${error.message}`
          : 'AI could not create this design',
      );
    }
  }

  private async campaignContext(
    userId: string,
    campaignId: string,
  ): Promise<string> {
    const campaign = await this.repository.getCampaignAiContext(
      userId,
      campaignId,
    );
    if (!campaign) throw new NotFoundException('Campaign not found');
    return JSON.stringify({
      campaign_title: campaign.title,
      organization_name: campaign.organization_name,
    });
  }
}
