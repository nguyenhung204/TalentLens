import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { BullMQModule } from '../bullmq';
import { GrpcClientModule } from '../grpc-client';
import { MailController } from './mail.controller';
import { MailService } from './mail.service';
import { MailWebhookService } from './mail-webhook.service';
import { MailQueueAdminService } from './mail-queue-admin.service';
import { MailOutboxRelay } from './mail-outbox.relay';
import { MailDeliveryWorker } from './mail-delivery.worker';
import { MailAuthoringService } from './mail-authoring.service';
import { MailAiService } from './mail-ai.service';
import { AdminAuditService } from '../admin-ops/admin-audit.service';

@Module({
  imports: [AuthModule, BullMQModule, GrpcClientModule],
  controllers: [MailController],
  providers: [
    MailService,
    MailWebhookService,
    MailQueueAdminService,
    MailAuthoringService,
    MailAiService,
    AdminAuditService,
    MailOutboxRelay,
    MailDeliveryWorker,
  ],
  exports: [MailService],
})
export class MailModule {}
