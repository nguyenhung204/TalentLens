import {
  Inject,
  Injectable,
  Logger,
  OnModuleDestroy,
  OnModuleInit,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import Redis from 'ioredis';
import { REDIS_CLIENT } from '../common/redis';
import { SessionRepository } from '../database';
import { GrpcClientService } from '../grpc-client';
import { runDetached } from '../common/async-utils';

const LOCK_KEY = 'interview:workflow-start-reconciliation:lock';
const DEFAULT_INTERVAL_MS = 5 * 60_000;
const DEFAULT_BATCH_SIZE = 100;

/**
 * Safety net for the DB -> workflow boundary.
 *
 * The transactional outbox remains the primary delivery path. This worker only
 * retries rows deliberately left in `starting`, so it neither polls all live
 * interviews nor treats `interviewing` as an unverified workflow state.
 */
@Injectable()
export class WorkflowStartReconciliationService
  implements OnModuleInit, OnModuleDestroy
{
  private readonly logger = new Logger(WorkflowStartReconciliationService.name);
  private timer: ReturnType<typeof setInterval> | null = null;
  private running = false;
  private readonly intervalMs: number;
  private readonly batchSize: number;

  constructor(
    private readonly config: ConfigService,
    private readonly sessions: SessionRepository,
    private readonly grpc: GrpcClientService,
    @Inject(REDIS_CLIENT) private readonly redis: Redis,
  ) {
    this.intervalMs = Math.max(
      60_000,
      Number(this.config.get<string>('WORKFLOW_START_RECONCILE_INTERVAL_MS')) ||
        DEFAULT_INTERVAL_MS,
    );
    this.batchSize = Math.max(
      1,
      Number(this.config.get<string>('WORKFLOW_START_RECONCILE_BATCH_SIZE')) ||
        DEFAULT_BATCH_SIZE,
    );
  }

  onModuleInit(): void {
    this.timer = setInterval(
      () =>
        runDetached(this.logger, 'Workflow start reconciliation', () =>
          this.reconcile(),
        ),
      this.intervalMs,
    );
  }

  onModuleDestroy(): void {
    if (this.timer) clearInterval(this.timer);
  }

  private async reconcile(): Promise<void> {
    if (this.running) return;
    const lockToken = `${process.pid}:${Date.now()}:${Math.random()}`;
    const acquired = await this.redis
      .set(LOCK_KEY, lockToken, 'PX', this.intervalMs - 1_000, 'NX')
      .catch((error) => {
        this.logger.warn(
          `Cannot acquire reconciliation lock: ${String(error)}`,
        );
        return null;
      });
    if (acquired !== 'OK') return;

    this.running = true;
    try {
      const sessions = await this.sessions.findStartingForWorkflowRecovery(
        this.batchSize,
      );
      for (const session of sessions) {
        try {
          await this.grpc.callInitiateWorkflow({
            sessionId: session.id,
            userId: session.user_id,
            jdId: session.job_description_id,
            cvId: session.cv_document_id ?? '',
            languagePreference: session.language_preference ?? 'en',
            hasCv: !!session.cv_document_id,
          });
          await this.sessions.confirmInterviewStarted(
            session.id,
            session.user_id,
          );
          this.logger.log(`Recovered workflow start for session ${session.id}`);
        } catch (error) {
          this.logger.warn(
            `Workflow start remains pending for session ${session.id}: ${
              error instanceof Error ? error.message : String(error)
            }`,
          );
        }
      }
    } finally {
      this.running = false;
      await this.redis
        .eval(
          'if redis.call("get", KEYS[1]) == ARGV[1] then return redis.call("del", KEYS[1]) end return 0',
          1,
          LOCK_KEY,
          lockToken,
        )
        .catch(() => undefined);
    }
  }
}
