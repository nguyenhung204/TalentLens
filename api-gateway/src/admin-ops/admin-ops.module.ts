import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { OutboxModule } from '../outbox';
import { BullMQModule } from '../bullmq';
import { GrpcClientModule } from '../grpc-client/grpc-client.module';
import { DependencyCheckerService } from '../health/dependency-checker.service';
import { MailQueueAdminService } from '../mail/mail-queue-admin.service';
import { AdminAuditService } from './admin-audit.service';
import { AdminOpsController } from './admin-ops.controller';
import { AdminOutboxController } from './admin-outbox.controller';
import { AdminTrendsController } from './admin-trends.controller';
import { GetOutboxEventUseCase } from './application/get-outbox-event.use-case';
import { GetTrendUseCase } from './application/get-trend.use-case';
import { ListOutboxUseCase } from './application/list-outbox.use-case';
import { RetryOutboxEventUseCase } from './application/retry-outbox-event.use-case';
import { ListWorkersUseCase } from './application/list-workers.use-case';
import { ListAuditPageUseCase } from './application/list-audit-page.use-case';
import { DEAD_LETTER_USE_CASES } from './application/dead-letter-use-cases';
import { DeadLettersService } from './dead-letters.service';
import { DlqArchiverConsumer } from './dlq-archiver.consumer';
import { KafkaLagService } from './kafka-lag.service';
import { OpsStatusService } from './ops-status.service';
import { SessionOpsService } from './session-ops.service';

/**
 * Admin operations console: system status, DLQ triage (with the archiver that
 * collects every `<topic>.dlq` record), audit log browsing and session retry.
 * Health probes and the mail monitor are reused, not reimplemented.
 */
@Module({
  imports: [ConfigModule, OutboxModule, BullMQModule, GrpcClientModule],
  controllers: [
    AdminOpsController,
    AdminTrendsController,
    AdminOutboxController,
  ],
  providers: [
    AdminAuditService,
    ...DEAD_LETTER_USE_CASES,
    GetTrendUseCase,
    ListWorkersUseCase,
    ListAuditPageUseCase,
    ListOutboxUseCase,
    GetOutboxEventUseCase,
    RetryOutboxEventUseCase,
    DeadLettersService,
    DlqArchiverConsumer,
    KafkaLagService,
    OpsStatusService,
    SessionOpsService,
    DependencyCheckerService,
    MailQueueAdminService,
  ],
})
export class AdminOpsModule {}
