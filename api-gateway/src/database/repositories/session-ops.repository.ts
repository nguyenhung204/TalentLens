import { Injectable } from '@nestjs/common';
import { PoolClient } from 'pg';
import { BaseRepository } from '../base.repository';

export interface ProblemSessionRow {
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

export interface ProblemSessionQuery {
  /** Statuses a session may be in to be considered. */
  statuses: string[];
  /** Statuses where the interview finished (integrity audit is due). */
  completedStatuses: string[];
  integrityGraceMinutes: number;
  lookbackDays: number;
  limit: number;
  offset: number;
  /** Whether transcript_corrections exists in this database. */
  hasTranscriptCorrections: boolean;
}

export interface ProblemSessionPageRows {
  rows: ProblemSessionRow[];
  /** Matching sessions over the whole lookback window (not just this page). */
  total: number;
}

export interface RichMediaJobLock {
  status: string;
  lease_expires_at: Date | null;
}

/** Persistence boundary for the admin "sessions with problems" console. */
@Injectable()
export class SessionOpsRepository extends BaseRepository {
  /** transcript_corrections is created by a later migration; probe for it. */
  async hasTranscriptCorrectionsTable(): Promise<boolean> {
    const result = await this.query<{ present: boolean }>(
      `SELECT to_regclass('public.transcript_corrections') IS NOT NULL AS present`,
    );
    return Boolean(result.rows[0]?.present);
  }

  async listProblemSessions(
    query: ProblemSessionQuery,
  ): Promise<ProblemSessionPageRows> {
    const transcriptDirty = query.hasTranscriptCorrections
      ? `EXISTS (
           SELECT 1 FROM transcript_corrections tc
           WHERE tc.session_id = s.id
             AND tc.corrected_at > COALESCE(er.completed_at, er.created_at, s.completed_at, s.created_at)
         )`
      : 'FALSE';

    // The count side is LEFT JOINed to the page so a page past the end still
    // returns one row carrying the total (with a NULL id, filtered below).
    const result = await this.query<
      Omit<ProblemSessionRow, 'id'> & { id: string | null; total_count: number }
    >(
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
       , filtered AS (
         SELECT * FROM base
         WHERE rich_media_status = 'failed'
            OR (NOT has_integrity AND integrity_due)
            OR status = 'evaluation_failed'
            OR evaluation_status = 'failed'
            OR transcript_dirty
       )
       SELECT p.*, t.total_count
       FROM (SELECT COUNT(*)::int AS total_count FROM filtered) t
       LEFT JOIN LATERAL (
         SELECT * FROM filtered
         ORDER BY COALESCE(completed_at, created_at) DESC, id DESC
         LIMIT $5 OFFSET $6
       ) p ON TRUE
       ORDER BY COALESCE(p.completed_at, p.created_at) DESC, p.id DESC`,
      [
        query.statuses,
        query.completedStatuses,
        query.integrityGraceMinutes,
        query.lookbackDays,
        query.limit,
        query.offset,
      ],
    );
    const total = Number(result.rows[0]?.total_count ?? 0);
    // Rows keep their total_count column; the service maps fields explicitly.
    const rows = result.rows.filter(
      (row): row is typeof row & ProblemSessionRow => row.id !== null,
    );
    return { rows, total };
  }

  /** Manifest revision of a session, or null when the session does not exist. */
  async findMediaManifestRevision(
    client: PoolClient,
    sessionId: string,
  ): Promise<{ media_manifest_revision: number } | null> {
    return this.queryOneWith<{ media_manifest_revision: number }>(
      client,
      'SELECT media_manifest_revision FROM interview_sessions WHERE id = $1',
      [sessionId],
    );
  }

  /** Lock the rich-media job row of a session (null when none exists). */
  async lockRichMediaJob(
    client: PoolClient,
    sessionId: string,
  ): Promise<RichMediaJobLock | null> {
    return this.queryOneWith<RichMediaJobLock>(
      client,
      `SELECT status, lease_expires_at FROM rich_media_jobs WHERE session_id = $1 FOR UPDATE`,
      [sessionId],
    );
  }

  async requeueRichMediaJob(
    client: PoolClient,
    sessionId: string,
  ): Promise<void> {
    await this.queryWith(
      client,
      `UPDATE rich_media_jobs
           SET status = 'pending', attempt_count = 0, next_attempt_at = NOW(),
               lease_token = NULL, lease_expires_at = NULL, last_error = NULL,
               updated_at = NOW()
           WHERE session_id = $1`,
      [sessionId],
    );
  }

  async enqueueRichMediaJob(
    client: PoolClient,
    sessionId: string,
    manifestRevision: number,
  ): Promise<void> {
    await this.queryWith(
      client,
      `INSERT INTO rich_media_jobs (session_id, manifest_revision, status, next_attempt_at)
           VALUES ($1, $2, 'pending', NOW())
           ON CONFLICT (session_id) DO NOTHING`,
      [sessionId, manifestRevision],
    );
  }

  /** Session status plus its recorded question count (as text). */
  async findStatusWithQuestionCount(
    sessionId: string,
  ): Promise<{ status: string; questions: string } | null> {
    return this.queryOne<{ status: string; questions: string }>(
      `SELECT s.status,
              (SELECT COUNT(*) FROM interview_qa qa WHERE qa.session_id = s.id)::text AS questions
       FROM interview_sessions s WHERE s.id = $1`,
      [sessionId],
    );
  }
}
