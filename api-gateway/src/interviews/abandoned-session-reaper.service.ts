import {
  Injectable,
  Logger,
  OnModuleDestroy,
  OnModuleInit,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { status as GrpcStatus } from '@grpc/grpc-js';
import {
  AbandonedSessionRepository,
  AuditLogRepository,
  TransactionManager,
} from '../database';
import { GrpcClientService } from '../grpc-client';
import { runDetached } from '../common/async-utils';

/** Transaction handle handed out by TransactionManager.execute. */
type TxClient = Parameters<Parameters<TransactionManager['execute']>[0]>[0];

/** last_interrupt_reason + audit marker for sessions closed by the reaper. */
export const ABANDONED_TIMEOUT_REASON = 'abandoned_timeout';
export const ABANDONED_AUDIT_ACTION = 'session_abandoned_timeout';

/** A paused session nobody resumed for this long is abandoned. */
export const PAUSED_ABANDON_AFTER_MIN = 30;
/** Interview time limit (workflow-service DefaultSessionTimeout). */
export const INTERVIEW_MAX_DURATION_MIN = 30;
/**
 * Extra idle time before an `interviewing` row counts as abandoned. A live
 * workflow closes its own session within limit + closeout (media wait 15' +
 * offline STT 2' + evaluation), so past this margin it is gone or stuck.
 */
export const INTERVIEWING_ABANDON_MARGIN_MIN = 30;
/**
 * A reaped session the workflow has not completed after this long (workflow
 * missing / unreachable) is moved to evaluation_failed, where HR can
 * re-evaluate it from the recorded answers (POST /reports/:id/re-evaluate).
 */
export const ABANDONED_CLOSEOUT_GRACE_MIN = 90;

const DEFAULT_INTERVAL_MS = 5 * 60_000;
const DEFAULT_BATCH_SIZE = 50;

export type AbandonOutcome = 'closeout' | 'forfeited';

export interface ReapedSession {
  sessionId: string;
  previousStatus: string;
  outcome: AbandonOutcome;
  answered: number;
}

/**
 * Closes interview sessions the candidate abandoned (closed the tab / lost
 * the network and never came back) so HR gets a report and the live seat is
 * released. Sessions with recorded answers take the normal completion path:
 * status `awaiting_media` + workflow `end` command -> closeout evaluates the
 * recorded answers and emits session.completed (report + integrity). Sessions
 * with no answer are `forfeited`, like the proctoring forfeit path.
 *
 * Multi-instance safe: candidates are claimed with FOR UPDATE SKIP LOCKED and
 * every transition is status-guarded, so concurrent ticks never double-close.
 */
@Injectable()
export class AbandonedSessionReaperService
  implements OnModuleInit, OnModuleDestroy
{
  private readonly logger = new Logger(AbandonedSessionReaperService.name);
  private timer: ReturnType<typeof setInterval> | null = null;
  private running = false;
  private readonly intervalMs: number;
  private readonly batchSize: number;

  constructor(
    private readonly config: ConfigService,
    private readonly tx: TransactionManager,
    private readonly abandoned: AbandonedSessionRepository,
    private readonly auditLogs: AuditLogRepository,
    private readonly grpc: GrpcClientService,
  ) {
    this.intervalMs = Math.max(
      60_000,
      Number(this.config.get<string>('ABANDONED_SESSION_REAP_INTERVAL_MS')) ||
        DEFAULT_INTERVAL_MS,
    );
    this.batchSize = Math.max(
      1,
      Number(this.config.get<string>('ABANDONED_SESSION_REAP_BATCH_SIZE')) ||
        DEFAULT_BATCH_SIZE,
    );
  }

  onModuleInit(): void {
    this.timer = setInterval(
      () =>
        runDetached(this.logger, 'Abandoned session reaper', () => this.tick()),
      this.intervalMs,
    );
    this.timer.unref?.();
  }

  onModuleDestroy(): void {
    if (this.timer) clearInterval(this.timer);
  }

  /** One pass: close newly abandoned sessions, then fail stale closeouts. */
  async tick(): Promise<void> {
    if (this.running) return;
    this.running = true;
    try {
      const reaped = await this.reapAbandoned();
      for (const session of reaped) await this.signalWorkflow(session);
      await this.failStaleCloseouts();
    } finally {
      this.running = false;
    }
  }

  async reapAbandoned(): Promise<ReapedSession[]> {
    return this.tx.execute(async (client) => {
      const stale = await this.abandoned.claimStale(
        client,
        PAUSED_ABANDON_AFTER_MIN,
        INTERVIEW_MAX_DURATION_MIN + INTERVIEWING_ABANDON_MARGIN_MIN,
        this.batchSize,
      );

      const reaped: ReapedSession[] = [];
      for (const row of stale) {
        const answered = Number(row.answered) || 0;
        const outcome: AbandonOutcome = answered > 0 ? 'closeout' : 'forfeited';
        const updated =
          outcome === 'closeout'
            ? await this.abandoned.markAwaitingMedia(
                client,
                row.id,
                ABANDONED_TIMEOUT_REASON,
              )
            : await this.abandoned.markForfeited(
                client,
                row.id,
                ABANDONED_TIMEOUT_REASON,
              );
        if (!updated) continue;
        await this.writeAudit(client, row.organization_id, row.id, {
          reason: ABANDONED_TIMEOUT_REASON,
          previous_status: row.status,
          idle_minutes: Number(row.idle_minutes) || 0,
          answered,
          outcome,
        });
        this.logger.warn(
          `Session ${row.id} abandoned (${row.status}, idle ${row.idle_minutes} min, ` +
            `${answered} answer(s)) -> ${outcome === 'closeout' ? 'awaiting_media + workflow end' : 'forfeited'} ` +
            `[${ABANDONED_TIMEOUT_REASON}]`,
        );
        reaped.push({
          sessionId: row.id,
          previousStatus: row.status,
          outcome,
          answered,
        });
      }
      return reaped;
    });
  }

  /** Post-commit workflow signal; a missing workflow fails the closeout now. */
  private async signalWorkflow(session: ReapedSession): Promise<void> {
    try {
      if (session.outcome === 'closeout') {
        await this.grpc.callNotifyCandidateEvent({
          sessionId: session.sessionId,
          eventType: 'end',
        });
      } else {
        await this.grpc.callNotifySessionForfeited({
          sessionId: session.sessionId,
          attemptCount: 0,
          reasons: [ABANDONED_TIMEOUT_REASON],
        });
      }
    } catch (error) {
      const code = (error as { code?: number }).code;
      const message = error instanceof Error ? error.message : String(error);
      if (session.outcome === 'closeout' && code === GrpcStatus.NOT_FOUND) {
        // No workflow left to evaluate: hand the recorded answers to HR.
        await this.failCloseout(session.sessionId, 'workflow_missing');
        return;
      }
      // Forfeit is already final in the DB. A closeout whose workflow could
      // not be reached is moved to evaluation_failed by failStaleCloseouts
      // once ABANDONED_CLOSEOUT_GRACE_MIN has passed without session.completed.
      this.logger.warn(
        `Workflow signal for abandoned session ${session.sessionId} failed: ${message}`,
      );
    }
  }

  /** Fail one reaped closeout right away (its workflow no longer exists). */
  private async failCloseout(sessionId: string, detail: string): Promise<void> {
    await this.failCloseouts(
      (client) =>
        this.abandoned.failCloseoutForSession(
          client,
          ABANDONED_TIMEOUT_REASON,
          sessionId,
        ),
      detail,
    );
  }

  /** Reaped closeouts the workflow never completed (unreachable / stuck). */
  async failStaleCloseouts(): Promise<void> {
    await this.failCloseouts(
      (client) =>
        this.abandoned.failStaleCloseouts(
          client,
          ABANDONED_TIMEOUT_REASON,
          ABANDONED_CLOSEOUT_GRACE_MIN,
          this.batchSize,
        ),
      'closeout_timeout',
    );
  }

  /**
   * awaiting_media -> evaluation_failed for reaped sessions only. A late
   * session.completed still overwrites this with the real result.
   */
  private async failCloseouts(
    fail: (
      client: TxClient,
    ) => Promise<Array<{ id: string; organization_id: string | null }>>,
    detail: string,
  ): Promise<void> {
    await this.tx.execute(async (client) => {
      const updated = await fail(client);
      for (const row of updated) {
        await this.writeAudit(client, row.organization_id, row.id, {
          reason: ABANDONED_TIMEOUT_REASON,
          previous_status: 'awaiting_media',
          outcome: 'evaluation_failed',
          detail,
        });
        this.logger.warn(
          `Abandoned session ${row.id} -> evaluation_failed (${detail}); ` +
            'HR can re-evaluate it from the recorded answers',
        );
      }
    });
  }

  private async writeAudit(
    client: TxClient,
    organizationId: string | null,
    sessionId: string,
    payload: Record<string, unknown>,
  ): Promise<void> {
    await this.auditLogs.insertSystemSessionAudit(client, {
      organizationId,
      action: ABANDONED_AUDIT_ACTION,
      sessionId,
      payload,
    });
  }
}
