import {
  BadRequestException,
  ConflictException,
  Inject,
  Injectable,
  NotFoundException,
  Optional,
  ServiceUnavailableException,
} from '@nestjs/common';
import { randomUUID } from 'crypto';
import type { Producer } from 'kafkajs';
import {
  ProcessedEventRepository,
  SessionOpsRepository,
  TransactionManager,
} from '../database';
import type { ProblemSessionRow } from '../database/repositories/session-ops.repository';
import { KAFKA_PRODUCER } from '../outbox';
import { withTimeout } from '../common/async-utils';
import { AdminAuditService } from './admin-audit.service';
import { REPLAYED_BY_HEADER } from './dead-letter.types';
import { Paginated, resolveAdminPage, toPaginated } from './domain/page';

export type SessionRetryStep = 'rich_media' | 'integrity';
export const SESSION_RETRY_STEPS: readonly SessionRetryStep[] = [
  'rich_media',
  'integrity',
];

export type SessionIssue =
  | 'rich_media_failed'
  | 'integrity_missing'
  | 'evaluation_failed'
  | 'transcript_needs_reevaluation';

export interface ProblemSession {
  sessionId: string;
  status: string;
  candidateName: string | null;
  campaignTitle: string | null;
  completedAt: string | null;
  createdAt: string;
  issues: SessionIssue[];
  richMediaStatus: string | null;
  richMediaError: string | null;
  richMediaAttempts: number | null;
  evaluationStatus: string | null;
  evaluationError: string | null;
}

export type ProblemSessionPage = Paginated<ProblemSession>;

export interface ProblemSessionFilter {
  status?: string;
  /** Lookback window in days (1-90, default 30). */
  days?: number;
  page?: number;
  pageSize?: number;
}

/** Sessions that may legitimately still be waiting for post-processing. */
export const POST_INTERVIEW_STATUSES = [
  'awaiting_media',
  'completed',
  'evaluating',
  'evaluation_failed',
  'media_failed',
  'system_failed',
];
/** Statuses where the interview finished, so `session.completed` was emitted. */
const COMPLETED_STATUSES = ['completed', 'evaluating', 'evaluation_failed'];
/** The integrity worker latches up to ~30 s on artifacts; give it ample slack. */
export const INTEGRITY_GRACE_MINUTES = 15;
export const LOOKBACK_DAYS_DEFAULT = 30;
export const LOOKBACK_DAYS_MAX = 90;
const SESSION_COMPLETED_TOPIC = 'session.completed';
const PUBLISH_TIMEOUT_MS = 10_000;
const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function iso(value: Date | string | null): string | null {
  if (!value) return null;
  return value instanceof Date
    ? value.toISOString()
    : new Date(value).toISOString();
}

export function issuesOf(row: ProblemSessionRow): SessionIssue[] {
  const issues: SessionIssue[] = [];
  if (row.rich_media_status === 'failed') issues.push('rich_media_failed');
  if (!row.has_integrity && row.integrity_due) issues.push('integrity_missing');
  if (
    row.status === 'evaluation_failed' ||
    row.evaluation_status === 'failed'
  ) {
    issues.push('evaluation_failed');
  }
  if (row.transcript_dirty) issues.push('transcript_needs_reevaluation');
  return issues;
}

/**
 * "Phiên có vấn đề": sessions whose post-interview pipeline (rich media,
 * integrity audit, evaluation, transcript correction) needs an operator, and
 * the retry actions for the steps the gateway can re-trigger itself.
 * Re-evaluation is owned by the reports module (`POST /reports/:id/re-evaluate`).
 */
@Injectable()
export class SessionOpsService {
  constructor(
    private readonly sessionOps: SessionOpsRepository,
    private readonly processedEvents: ProcessedEventRepository,
    private readonly tx: TransactionManager,
    private readonly audit: AdminAuditService,
    @Optional()
    @Inject(KAFKA_PRODUCER)
    private readonly producer?: Producer,
  ) {}

  async listProblemSessions(
    filter: ProblemSessionFilter = {},
  ): Promise<ProblemSessionPage> {
    const { status } = filter;
    if (status && !POST_INTERVIEW_STATUSES.includes(status)) {
      throw new BadRequestException(
        `status must be one of: ${POST_INTERVIEW_STATUSES.join(', ')}`,
      );
    }
    const statuses = status ? [status] : POST_INTERVIEW_STATUSES;
    // transcript_corrections is created by the report/transcript migration;
    // degrade gracefully on a database that does not have it yet.
    const hasTranscriptCorrections =
      await this.sessionOps.hasTranscriptCorrectionsTable();

    const { page, pageSize, offset } = resolveAdminPage(filter);
    const lookbackDays = Math.min(
      LOOKBACK_DAYS_MAX,
      Math.max(1, Math.floor(filter.days ?? LOOKBACK_DAYS_DEFAULT)),
    );
    const { rows, total } = await this.sessionOps.listProblemSessions({
      statuses,
      completedStatuses: COMPLETED_STATUSES,
      integrityGraceMinutes: INTEGRITY_GRACE_MINUTES,
      lookbackDays,
      limit: pageSize,
      offset,
      hasTranscriptCorrections,
    });
    const items = rows.map((row) => ({
      sessionId: row.id,
      status: row.status,
      candidateName: row.candidate_name,
      campaignTitle: row.campaign_title,
      completedAt: iso(row.completed_at),
      createdAt: iso(row.created_at) ?? '',
      issues: issuesOf(row),
      richMediaStatus: row.rich_media_status,
      richMediaError: row.rich_media_error,
      richMediaAttempts: row.rich_media_attempts,
      evaluationStatus: row.evaluation_status,
      evaluationError: row.evaluation_error,
    }));
    return toPaginated(items, total, page, pageSize);
  }

  async retry(
    sessionId: string,
    step: unknown,
    actorUserId: string,
  ): Promise<{ sessionId: string; step: SessionRetryStep; result: string }> {
    if (!UUID_RE.test(sessionId))
      throw new BadRequestException('Invalid session id');
    if (!SESSION_RETRY_STEPS.includes(step as SessionRetryStep)) {
      throw new BadRequestException(
        `step must be one of: ${SESSION_RETRY_STEPS.join(', ')}`,
      );
    }
    const typedStep = step as SessionRetryStep;
    const result =
      typedStep === 'rich_media'
        ? await this.retryRichMedia(sessionId, actorUserId)
        : await this.retryIntegrity(sessionId, actorUserId);
    return { sessionId, step: typedStep, result };
  }

  /**
   * Re-arm the durable rich-media job: the ai-service worker polls
   * `rich_media_jobs` and claims due `pending` rows itself, so no Kafka
   * message is needed. A job that is being processed right now is left alone.
   */
  private async retryRichMedia(
    sessionId: string,
    actorUserId: string,
  ): Promise<string> {
    return this.tx.execute(async (client) => {
      const session = await this.sessionOps.findMediaManifestRevision(
        client,
        sessionId,
      );
      if (!session) throw new NotFoundException('Session not found');

      const current = await this.sessionOps.lockRichMediaJob(client, sessionId);
      if (
        current?.status === 'processing' &&
        current.lease_expires_at &&
        new Date(current.lease_expires_at).getTime() > Date.now()
      ) {
        throw new ConflictException('Rich media is being processed right now');
      }
      let outcome: string;
      if (current) {
        await this.sessionOps.requeueRichMediaJob(client, sessionId);
        outcome = 'requeued';
      } else {
        await this.sessionOps.enqueueRichMediaJob(
          client,
          sessionId,
          session.media_manifest_revision ?? 0,
        );
        outcome = 'enqueued';
      }
      await this.audit.record(
        {
          actorUserId,
          action: 'session.retry.rich_media',
          entityType: 'interview_session',
          entityId: sessionId,
          payload: { previousStatus: current?.status ?? null, outcome },
        },
        client,
      );
      return outcome;
    });
  }

  /**
   * The integrity worker is driven only by `session.completed`. Re-emit that
   * trigger with a fresh event id and pre-mark the id as processed for the
   * gateway's own session.completed consumer, so the HR evaluation that
   * consumer writes is never overwritten by this minimal payload. The
   * rich-media worker also sees it but only enqueues a job at revision 0,
   * which never resets an existing job.
   */
  private async retryIntegrity(
    sessionId: string,
    actorUserId: string,
  ): Promise<string> {
    const row = await this.sessionOps.findStatusWithQuestionCount(sessionId);
    if (!row) throw new NotFoundException('Session not found');
    if (!COMPLETED_STATUSES.includes(row.status)) {
      throw new ConflictException(
        `Integrity audit runs after the interview completes (status: ${row.status})`,
      );
    }
    if (!this.producer)
      throw new ServiceUnavailableException('Kafka producer unavailable');

    const eventId = `admin-retry:${randomUUID()}`;
    await this.processedEvents.markProcessed(eventId, SESSION_COMPLETED_TOPIC);
    const envelope = {
      event_id: eventId,
      event_type: SESSION_COMPLETED_TOPIC,
      timestamp: new Date().toISOString(),
      source: 'api-gateway.admin-ops',
      payload: {
        sessionId,
        total_questions: Number(row.questions ?? 0),
        adminRetry: 'integrity',
      },
    };
    try {
      await withTimeout(
        this.producer.send({
          topic: SESSION_COMPLETED_TOPIC,
          messages: [
            {
              key: sessionId,
              value: JSON.stringify(envelope),
              headers: {
                [REPLAYED_BY_HEADER]: actorUserId,
                'x-admin-retry': 'integrity',
              },
            },
          ],
        }),
        PUBLISH_TIMEOUT_MS,
        'integrity retry publish',
      );
    } catch (error) {
      throw new ServiceUnavailableException(
        `Could not publish the integrity trigger: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
    await this.audit.record({
      actorUserId,
      action: 'session.retry.integrity',
      entityType: 'interview_session',
      entityId: sessionId,
      payload: { eventId },
    });
    return 'triggered';
  }
}
