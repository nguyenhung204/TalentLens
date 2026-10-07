import {
  Injectable,
  Logger,
  OnModuleDestroy,
  OnModuleInit,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { PoolClient } from 'pg';
import {
  AnswerSubmissionRepository,
  AnswerSubmissionRow,
  DatabaseService,
} from '../database';
import pLimit from 'p-limit';
import { GrpcClientService } from '../grpc-client';
import { createRetryOptions } from '../grpc-client/retry-policy';
import { runDetached } from '../common/async-utils';

/**
 * Delivers durable answer submissions to Temporal.
 *
 * It intentionally retries forever with bounded backoff: losing an answer is
 * worse than temporarily delaying a turn, and Temporal's submissionId gate
 * makes redelivery safe. SELECT ... FOR UPDATE SKIP LOCKED permits multiple
 * Gateway instances without double dispatching one row concurrently.
 *
 * Rows of one claim are delivered with bounded concurrency and an explicit
 * per-call deadline, and the lease is derived from the worst-case retry budget
 * of a claim so it cannot expire (and be double-claimed) mid-delivery.
 */
@Injectable()
export class AnswerSubmissionRelayWorker
  implements OnModuleInit, OnModuleDestroy
{
  private readonly logger = new Logger(AnswerSubmissionRelayWorker.name);
  private pollInterval: ReturnType<typeof setInterval> | null = null;
  private isPolling = false;
  private readonly intervalMs: number;
  private readonly batchSize: number;
  private readonly leaseSeconds: number;
  private readonly concurrency: number;
  private readonly callDeadlineMs: number;

  constructor(
    private readonly db: DatabaseService,
    private readonly submissions: AnswerSubmissionRepository,
    private readonly grpc: GrpcClientService,
    config: ConfigService,
  ) {
    this.intervalMs =
      Number(config.get<string>('ANSWER_SUBMISSION_RELAY_INTERVAL_MS')) || 500;
    this.concurrency = Math.max(
      1,
      Number(config.get<string>('ANSWER_SUBMISSION_RELAY_CONCURRENCY')) || 5,
    );
    this.batchSize =
      Number(config.get<string>('ANSWER_SUBMISSION_RELAY_BATCH_SIZE')) ||
      this.concurrency * 2;
    this.callDeadlineMs =
      Number(config.get<string>('ANSWER_SUBMISSION_RELAY_CALL_DEADLINE_MS')) ||
      6_000;
    // Worst case for one row: every gRPC attempt hits its deadline, plus the
    // client's retry backoff, plus the DB outcome write.
    const retry = createRetryOptions();
    const perRowMs =
      (retry.maxRetries + 1) * this.callDeadlineMs +
      retry.maxRetries * retry.maxDelayMs * (1 + retry.jitterFactor) +
      2_000;
    const waves = Math.ceil(this.batchSize / this.concurrency);
    const minLeaseSeconds = Math.ceil((waves * perRowMs) / 1000) + 5;
    this.leaseSeconds = Math.max(
      Number(config.get<string>('ANSWER_SUBMISSION_RELAY_LEASE_SECONDS')) || 0,
      minLeaseSeconds,
    );
  }

  onModuleInit(): void {
    this.start();
  }

  onModuleDestroy(): void {
    this.stop();
  }

  start(): void {
    if (this.pollInterval) return;
    this.pollInterval = setInterval(
      () =>
        runDetached(this.logger, 'Answer submission relay poll', () =>
          this.poll(),
        ),
      this.intervalMs,
    );
    runDetached(this.logger, 'Answer submission relay poll', () => this.poll());
    this.logger.log(
      `Answer submission relay started (interval=${this.intervalMs}ms, batch=${this.batchSize}, concurrency=${this.concurrency}, deadline=${this.callDeadlineMs}ms, lease=${this.leaseSeconds}s)`,
    );
  }

  stop(): void {
    if (!this.pollInterval) return;
    clearInterval(this.pollInterval);
    this.pollInterval = null;
  }

  /** Trigger a best-effort immediate poll after the HTTP transaction commits. */
  wake(): void {
    runDetached(this.logger, 'Answer submission relay wake', () => this.poll());
  }

  async poll(): Promise<void> {
    if (this.isPolling) return;
    this.isPolling = true;
    try {
      const rows = await this.claimLeases();
      if (rows.length === 0) return;
      const limit = pLimit(this.concurrency);
      const results = await Promise.allSettled(
        rows.map((row) => limit(() => this.deliver(row))),
      );
      for (const result of results) {
        if (result.status === 'rejected') {
          // The lease expires and the row is retried by a later poll.
          this.logger.error(
            `Answer submission delivery bookkeeping failed: ${result.reason instanceof Error ? result.reason.message : String(result.reason)}`,
          );
        }
      }
    } catch (error) {
      this.logger.error(
        `Answer submission relay poll failed: ${error instanceof Error ? error.message : String(error)}`,
      );
    } finally {
      this.isPolling = false;
    }
  }

  private async claimLeases(): Promise<AnswerSubmissionRow[]> {
    let client: PoolClient | null = null;
    try {
      client = await this.db.getClient();
      await client.query('BEGIN');
      const rows = await this.submissions.claimForDelivery(
        client,
        this.batchSize,
        this.leaseSeconds,
      );
      await client.query('COMMIT');
      return rows;
    } catch (error) {
      await client?.query('ROLLBACK').catch(() => undefined);
      throw error;
    } finally {
      client?.release();
    }
  }

  private async deliver(row: AnswerSubmissionRow): Promise<void> {
    const leaseToken = row.lease_token;
    if (!leaseToken) {
      this.logger.error(
        `Claimed answer submission without lease token id=${row.id}`,
      );
      return;
    }
    try {
      const ack = await this.grpc.callSubmitAnswer(
        {
          sessionId: row.session_id,
          questionId: row.question_id,
          turnId: row.turn_id,
          answerText: row.answer_text,
          answerAudioPath: row.answer_audio_path ?? '',
          answerDurationMs: row.answer_duration_ms,
          submissionId: row.submission_id,
          conversationalContext: '',
          contextSource: '',
          contextConfidence: 0,
        },
        { deadlineMs: this.callDeadlineMs },
      );
      if (!ack.acknowledged) {
        throw new Error(
          'Workflow Service did not acknowledge submit_answer signal',
        );
      }
      const updated = await this.submissions.markSignaled(row.id, leaseToken);
      if (!updated) {
        this.logger.debug(
          `submit_answer relay acknowledgement lost its lease submission=${row.submission_id}`,
        );
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      const updated = await this.submissions.markRetryWait(
        row.id,
        leaseToken,
        row.signal_attempt_count,
        message,
      );
      if (updated) {
        this.logger.warn(
          `submit_answer relay entered retry_wait submission=${row.submission_id} session=${row.session_id}: ${message}`,
        );
      } else {
        this.logger.debug(
          `submit_answer relay failure lost its lease submission=${row.submission_id}`,
        );
      }
    }
  }
}
