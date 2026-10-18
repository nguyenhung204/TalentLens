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
import { DatabaseService, TransactionManager } from '../database';
import { KAFKA_PRODUCER } from '../outbox';
import { withTimeout } from '../common/async-utils';
import { AdminAuditService } from './admin-audit.service';
import { REPLAYED_BY_HEADER } from './dead-letter.types';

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

export interface ProblemSessionPage {
  items: ProblemSession[];
  /** Server cap on rows; `capped` means older problem sessions were cut off. */
  limit: number;
  capped: boolean;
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
const LOOKBACK_DAYS = 30;
export const PROBLEM_LIMIT = 200;
const SESSION_COMPLETED_TOPIC = 'session.completed';
const PUBLISH_TIMEOUT_MS = 10_000;
const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

interface ProblemRow {
  id: string;
  status: string;
  candidate_name: string | null;
  campaign_title: string | null;
  completed_at: Date | string | null;
  created_at: Date | string;
  rich_media_status: string | null;
  rich_media_error: string | null;
  rich_media_attempts: number | null;
  has_integrity: boolean;
  evaluation_status: string | null;
  evaluation_error: string | null;
  transcript_dirty: boolean;
  integrity_due: boolean;
}

function iso(value: Date | string | null): string | null {
  if (!value) return null;
  return value instanceof Date
    ? value.toISOString()
    : new Date(value).toISOString();
}

export function issuesOf(row: ProblemRow): SessionIssue[] {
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
    private readonly db: DatabaseService,
    private readonly tx: TransactionManager,
    private readonly audit: AdminAuditService,
    @Optional()
    @Inject(KAFKA_PRODUCER)
    private readonly producer?: Producer,
  ) {}

  async listProblemSessions(status?: string): Promise<ProblemSessionPage> {
    if (status && !POST_INTERVIEW_STATUSES.includes(status)) {
      throw new BadRequestException(
        `status must be one of: ${POST_INTERVIEW_STATUSES.join(', ')}`,
      );
    }
    const statuses = status ? [status] : POST_INTERVIEW_STATUSES;
    // transcript_corrections is created by the report/transcript migration;
    // degrade gracefully on a database that does not have it yet.
    const corrections = await this.db.query<{ present: boolean }>(
      `SELECT to_regclass('public.transcript_corrections') IS NOT NULL AS present`,
    );
    const transcriptDirty = corrections.rows[0]?.present
      ? `EXISTS (
           SELECT 1 FROM transcript_corrections tc
           WHERE tc.session_id = s.id
             AND tc.corrected_at > COALESCE(er.completed_at, er.created_at, s.completed_at, s.created_at)
         )`
      : 'FALSE';

    const result = await this.db.query<ProblemRow>(
      `WITH base AS (
         SELECT s.id, s.status, s.completed_at, s.created_at,
                cand.full_name AS candidate_name,
                camp.title AS campaign_title,
                job.status AS rich_media_status,
                job.last_error AS rich_media_error,
                job.attempt_count AS rich_media_attempts,
                (ir.session_id IS NOT NULL) AS has_integrity,
                (s.status = ANY($2::text[])
                  AND COALESCE(s.completed_at, s.created_at)
                      < NOW() - ($3 * INTERVAL '1 minute')) AS integrity_due,
                er.status AS evaluation_status,
                er.error_message AS evaluation_error,
                ${transcriptDirty} AS transcript_dirty
         FROM interview_sessions s
         LEFT JOIN candidates cand ON cand.id = s.candidate_id
         LEFT JOIN campaigns camp ON camp.id = s.campaign_id
         LEFT JOIN rich_media_jobs job ON job.session_id = s.id
         LEFT JOIN integrity_reports ir ON ir.session_id = s.id
         LEFT JOIN LATERAL (
           SELECT status, error_message, completed_at, created_at
           FROM evaluation_runs
           WHERE session_id = s.id
           ORDER BY created_at DESC
           LIMIT 1
         ) er ON TRUE
         WHERE s.status = ANY($1::text[])
           AND s.created_at > NOW() - ($4 * INTERVAL '1 day')
       )
       SELECT * FROM base
       WHERE rich_media_status = 'failed'
          OR (NOT has_integrity AND integrity_due)
          OR status = 'evaluation_failed'
          OR evaluation_status = 'failed'
          OR transcript_dirty
       ORDER BY COALESCE(completed_at, created_at) DESC
       LIMIT $5`,
      [
        statuses,
        COMPLETED_STATUSES,
        INTEGRITY_GRACE_MINUTES,
        LOOKBACK_DAYS,
        // One extra row tells the console the list was truncated.
        PROBLEM_LIMIT + 1,
      ],
    );
    const capped = result.rows.length > PROBLEM_LIMIT;
    const items = result.rows.slice(0, PROBLEM_LIMIT).map((row) => ({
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
    return { items, limit: PROBLEM_LIMIT, capped };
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
      const session = await client.query<{ media_manifest_revision: number }>(
        'SELECT media_manifest_revision FROM interview_sessions WHERE id = $1',
        [sessionId],
      );
      if (!session.rows[0]) throw new NotFoundException('Session not found');

      const job = await client.query<{
        status: string;
        lease_expires_at: Date | null;
      }>(
        `SELECT status, lease_expires_at FROM rich_media_jobs WHERE session_id = $1 FOR UPDATE`,
        [sessionId],
      );
      const current = job.rows[0];
      if (
        current?.status === 'processing' &&
        current.lease_expires_at &&
        new Date(current.lease_expires_at).getTime() > Date.now()
      ) {
        throw new ConflictException('Rich media is being processed right now');
      }
      let outcome: string;
      if (current) {
        await client.query(
          `UPDATE rich_media_jobs
           SET status = 'pending', attempt_count = 0, next_attempt_at = NOW(),
               lease_token = NULL, lease_expires_at = NULL, last_error = NULL,
               updated_at = NOW()
           WHERE session_id = $1`,
          [sessionId],
        );
        outcome = 'requeued';
      } else {
        await client.query(
          `INSERT INTO rich_media_jobs (session_id, manifest_revision, status, next_attempt_at)
           VALUES ($1, $2, 'pending', NOW())
           ON CONFLICT (session_id) DO NOTHING`,
          [sessionId, session.rows[0].media_manifest_revision ?? 0],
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
    const session = await this.db.query<{ status: string; questions: string }>(
      `SELECT s.status,
              (SELECT COUNT(*) FROM interview_qa qa WHERE qa.session_id = s.id)::text AS questions
       FROM interview_sessions s WHERE s.id = $1`,
      [sessionId],
    );
    const row = session.rows[0];
    if (!row) throw new NotFoundException('Session not found');
    if (!COMPLETED_STATUSES.includes(row.status)) {
      throw new ConflictException(
        `Integrity audit runs after the interview completes (status: ${row.status})`,
      );
    }
    if (!this.producer)
      throw new ServiceUnavailableException('Kafka producer unavailable');

    const eventId = `admin-retry:${randomUUID()}`;
    await this.db.query(
      `INSERT INTO processed_events (event_id, topic, processed_at)
       VALUES ($1, $2, NOW()) ON CONFLICT (event_id) DO NOTHING`,
      [eventId, SESSION_COMPLETED_TOPIC],
    );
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
