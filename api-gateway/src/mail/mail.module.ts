import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { BullMQModule } from '../bullmq';
import { GrpcClientModule } from '../grpc-client';
import { MailController } from './mail.controller';
import { MailBulkController } from './mail-bulk.controller';
import { MailService } from './mail.service';
import { MailWebhookService } from './mail-webhook.service';
import { MailQueueAdminService } from './mail-queue-admin.service';
import { MailOutboxRelay } from './mail-outbox.relay';
import { MailDeliveryWorker } from './mail-delivery.worker';
import { MailAuthoringService } from './mail-authoring.service';
import { MailAiService } from './mail-ai.service';
import { AdminAuditService } from '../admin-ops/admin-audit.service';
import { InvitationComposer } from './application/invitation-composer';
import { GetInvitationEmailDraftsUseCase } from './application/get-invitation-email-drafts.use-case';
import { SendInvitationEmailUseCase } from './application/send-invitation-email.use-case';
import { BulkSendInvitationEmailsUseCase } from './application/bulk-send-invitation-emails.use-case';
import { PreviewMailUseCase } from './application/preview-mail.use-case';
import { ListMailDeliveriesUseCase } from './application/list-mail-deliveries.use-case';
import { ResendMailUseCase } from './application/resend-mail.use-case';
import { ResolveBulkAudienceUseCase } from './application/resolve-bulk-audience.use-case';
import { BulkSendByFilterUseCase } from './application/bulk-send-by-filter.use-case';
import { DesignResolver } from './application/authoring/design-resolver';
import { ListMailLibraryUseCase } from './application/authoring/list-mail-library.use-case';
import { CreateDesignDraftUseCase } from './application/authoring/create-design-draft.use-case';
import { CreateNextDraftUseCase } from './application/authoring/create-next-draft.use-case';
import { UpdateDesignDraftUseCase } from './application/authoring/update-design-draft.use-case';
import { ReleaseDesignUseCase } from './application/authoring/release-design.use-case';
import { CreateOrganizationDesignUseCase } from './application/authoring/create-organization-design.use-case';
import { CreateCustomTemplateUseCase } from './application/authoring/create-custom-template.use-case';
import { UpdateCustomTemplateUseCase } from './application/authoring/update-custom-template.use-case';
import { AttachCampaignMailUseCase } from './application/authoring/attach-campaign-mail.use-case';

const MAIL_USE_CASES = [
  InvitationComposer,
  GetInvitationEmailDraftsUseCase,
  SendInvitationEmailUseCase,
  BulkSendInvitationEmailsUseCase,
  PreviewMailUseCase,
  ListMailDeliveriesUseCase,
  ResendMailUseCase,
  ResolveBulkAudienceUseCase,
  BulkSendByFilterUseCase,
];

const MAIL_AUTHORING_USE_CASES = [
  DesignResolver,
  ListMailLibraryUseCase,
  CreateDesignDraftUseCase,
  CreateNextDraftUseCase,
  UpdateDesignDraftUseCase,
  ReleaseDesignUseCase,
  CreateOrganizationDesignUseCase,
  CreateCustomTemplateUseCase,
  UpdateCustomTemplateUseCase,
  AttachCampaignMailUseCase,
];

@Module({
  imports: [AuthModule, BullMQModule, GrpcClientModule],
  controllers: [MailController, MailBulkController],
  providers: [
    MailService,
    MailWebhookService,
    MailQueueAdminService,
    MailAuthoringService,
    MailAiService,
    AdminAuditService,
    MailOutboxRelay,
    MailDeliveryWorker,
    ...MAIL_USE_CASES,
    ...MAIL_AUTHORING_USE_CASES,
  ],
  exports: [MailService],
})
export class MailModule {}
