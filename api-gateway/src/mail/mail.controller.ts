import {
  BadRequestException,
  Body,
  Controller,
  Get,
  Headers,
  HttpCode,
  HttpStatus,
  Param,
  Post,
  Patch,
  Query,
  Req,
  Res,
  UseGuards,
} from '@nestjs/common';
import type { Response } from 'express';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import type { JwtPayload } from '../auth/interfaces/jwt-payload.interface';
import { Role } from '../auth/roles/role.enum';
import { Roles } from '../auth/roles/roles.decorator';
import { RolesGuard } from '../auth/roles/roles.guard';
import { MailService } from './mail.service';
import { MailWebhookService } from './mail-webhook.service';
import { MailQueueAdminService } from './mail-queue-admin.service';
import { MailAuthoringService } from './mail-authoring.service';
import { Public } from '../auth/decorators/public.decorator';
import {
  BulkSendInvitationEmailDto,
  MailListQueryDto,
  PreviewMailDto,
} from './dto';
import {
  AttachCampaignMailDto,
  CreateCustomMailTemplateDto,
  CreateMailDesignDraftDto,
  GenerateMailContentDto,
  GenerateMailDesignDto,
  UpdateCustomMailTemplateDto,
  UpdateMailDesignDraftDto,
} from './mail-authoring.dto';
import { MailAiService } from './mail-ai.service';
import type { MailQueueAction } from './mail.types';
import { RouteThrottle } from '../rate-limit/route-throttle.guard';

@Controller('mail')
@UseGuards(RolesGuard)
@Roles(Role.Recruiter)
export class MailController {
  constructor(
    private readonly mail: MailService,
    private readonly authoring: MailAuthoringService,
    private readonly ai: MailAiService,
    private readonly webhooks: MailWebhookService,
    private readonly queueAdmin: MailQueueAdminService,
  ) {}

  @Public()
  @Roles()
  @Post('webhooks/resend')
  async resendWebhook(
    @Headers() headers: Record<string, string | string[] | undefined>,
    @Req() request: { rawBody?: Buffer },
    @Body() body: unknown,
  ) {
    const rawBody = request.rawBody ?? Buffer.from(JSON.stringify(body));
    await this.webhooks.receiveResendWebhook(headers, rawBody);
    return { received: true };
  }

  @Get()
  list(@CurrentUser() user: JwtPayload, @Query() query: MailListQueryDto) {
    return this.mail.list({ userId: user.sub, query });
  }

  /** HR library: released system designs plus resources isolated to the caller's organization. */
  @Get('library')
  library(@CurrentUser() user: JwtPayload) {
    return this.authoring.listLibrary(user.sub);
  }

  @Get('custom-templates')
  customTemplates(@CurrentUser() user: JwtPayload) {
    return this.authoring
      .listLibrary(user.sub)
      .then((library) => library.custom_templates);
  }

  @Post('custom-templates')
  createCustomTemplate(
    @CurrentUser() user: JwtPayload,
    @Body() dto: CreateCustomMailTemplateDto,
  ) {
    return this.authoring.createCustomTemplate(user.sub, {
      organizationId: dto.organization_id,
      name: dto.name,
      designVersionId: dto.design_version_id,
      organizationDesignId: dto.organization_design_id,
      html: dto.design_html,
      content: { subject: dto.subject, body: dto.body, language: dto.language },
    });
  }

  @Patch('custom-templates/:id')
  updateCustomTemplate(
    @CurrentUser() user: JwtPayload,
    @Param('id') id: string,
    @Body() dto: UpdateCustomMailTemplateDto,
  ) {
    return this.authoring.updateCustomTemplate(user.sub, id, {
      name: dto.name,
      html: dto.design_html,
      content: dto.content
        ? {
            subject: dto.content.subject,
            body: dto.content.body,
            language: dto.content.language,
          }
        : undefined,
    });
  }

  @Get('admin/designs')
  @Roles(Role.Admin)
  adminDesigns() {
    return this.authoring.listAdminDesigns();
  }

  @Post('admin/designs')
  @Roles(Role.Admin)
  createDesignDraft(
    @CurrentUser() user: JwtPayload,
    @Body() dto: CreateMailDesignDraftDto,
  ) {
    return this.authoring.createDesignDraft(user.sub, dto);
  }

  @Post('admin/designs/:id/versions')
  @Roles(Role.Admin)
  createDesignVersion(
    @CurrentUser() user: JwtPayload,
    @Param('id') id: string,
  ) {
    return this.authoring.createNextDraft(user.sub, id);
  }

  @Patch('admin/design-versions/:id')
  @Roles(Role.Admin)
  updateDesignDraft(
    @Param('id') id: string,
    @Body() dto: UpdateMailDesignDraftDto,
  ) {
    return this.authoring.updateDesignDraft(id, dto);
  }

  @Post('admin/design-versions/:id/release')
  @Roles(Role.Admin)
  releaseDesign(@CurrentUser() user: JwtPayload, @Param('id') id: string) {
    return this.authoring.releaseDesign(id, user.sub);
  }

  @Get('campaigns/:campaignId/mail')
  async campaignMail(
    @CurrentUser() user: JwtPayload,
    @Param('campaignId') campaignId: string,
    @Res({ passthrough: true }) res: Response,
  ) {
    const mail = await this.authoring.getCampaignMail(user.sub, campaignId);
    if (!mail) {
      res.status(HttpStatus.NO_CONTENT);
      return;
    }
    return mail;
  }

  @Post('campaigns/:campaignId/mail')
  attachCampaignMail(
    @CurrentUser() user: JwtPayload,
    @Param('campaignId') campaignId: string,
    @Body() dto: AttachCampaignMailDto,
  ) {
    return this.authoring.attachCampaignMail(user.sub, campaignId, {
      designVersionId: dto.design_version_id,
      organizationDesignId: dto.organization_design_id,
      customTemplateId: dto.custom_template_id,
      designHtml: dto.design_html,
      saveAsCustomTemplate: dto.save_as_custom_template,
      customTemplateName: dto.custom_template_name,
      content: { subject: dto.subject, body: dto.body, language: dto.language },
    });
  }

  @Get('ai/quota')
  getAiQuota(@CurrentUser() user: JwtPayload) {
    return this.ai.getAiQuota(user.sub);
  }

  @Post('ai/content-v2')
  generateContent(
    @CurrentUser() user: JwtPayload,
    @Body() dto: GenerateMailContentDto,
  ) {
    return this.ai.generateContent(user.sub, dto);
  }

  @Post('ai/design')
  generateDesign(
    @CurrentUser() user: JwtPayload,
    @Body() dto: GenerateMailDesignDto,
  ) {
    return this.ai.generateDesign(user.sub, dto);
  }

  @Get('monitor')
  @Roles(Role.Admin)
  monitor() {
    return this.queueAdmin.monitor();
  }

  @Post('monitor/:action')
  @Roles(Role.Admin)
  queueAction(
    @CurrentUser() user: JwtPayload,
    @Param('action') action: string,
  ) {
    if (!['pause', 'resume', 'retry-failed'].includes(action)) {
      throw new BadRequestException(
        'action must be one of: pause, resume, retry-failed',
      );
    }
    return this.queueAdmin.adminQueueAction({
      userId: user.sub,
      action: action as MailQueueAction,
    });
  }

  @Post('bulk-send')
  @RouteThrottle({
    name: 'mail-bulk-send',
    limit: 10,
    windowSeconds: 60,
    by: 'user',
  })
  bulkSend(
    @CurrentUser() user: JwtPayload,
    @Body() dto: BulkSendInvitationEmailDto,
  ) {
    return this.mail.bulkSendInvitationEmails({
      actorUserId: user.sub,
      inviteIds: dto.invite_ids,
      subject: dto.subject,
      body: dto.body,
      designHtml: dto.design_html,
      language: dto.language,
      organizationId: dto.organization_id,
    });
  }

  /** HTML + text produced by the same renderer that sends the mail. */
  @Post('preview')
  @HttpCode(HttpStatus.OK)
  @RouteThrottle({
    name: 'mail-preview',
    limit: 120,
    windowSeconds: 60,
    by: 'user',
  })
  preview(@CurrentUser() user: JwtPayload, @Body() dto: PreviewMailDto) {
    return this.mail.preview({
      actorUserId: user.sub,
      inviteId: dto.invite_id,
      subject: dto.subject,
      body: dto.body,
      designHtml: dto.design_html,
      language: dto.language,
    });
  }

  @Get(':id')
  get(@CurrentUser() user: JwtPayload, @Param('id') id: string) {
    return this.mail.get({ userId: user.sub, deliveryId: id });
  }

  @Post(':id/resend')
  @RouteThrottle({
    name: 'mail-resend',
    limit: 20,
    windowSeconds: 60,
    by: 'user',
  })
  resend(@CurrentUser() user: JwtPayload, @Param('id') id: string) {
    return this.mail.resend({ userId: user.sub, deliveryId: id });
  }
}
