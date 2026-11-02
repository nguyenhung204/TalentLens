import { Injectable, NotFoundException } from '@nestjs/common';
import { PoolClient } from 'pg';
import { BaseRepository } from '../base.repository';

export interface SessionRow {
  id: string;
  user_id: string;
  job_description_id: string;
  cv_document_id: string | null;
  language_preference: string;
  status: string;
  started_at: Date | null;
  completed_at: Date | null;
  duration_seconds: number | null;
  overall_score: number | null;
  summary: Record<string, unknown> | null;
  created_at: Date;
  campaign_id: string | null;
  candidate_id: string | null;
  attempt_count: number | null;
  max_attempts: number | null;
  paused_at: Date | null;
  last_interrupt_reason: string | null;
  coverage_json: unknown;
  current_question_index?: number;
  last_activity_at?: Date | null;
}

export interface CreateSessionInput {
  userId: string;
  jobDescriptionId: string;
  cvDocumentId?: string | null;
  languagePreference: string;
}

/**
 * SessionRepository — single source of truth for interview_sessions table.
 */
/**
 * Sessions visible in a user's own history ($1 = user id): sessions they
 * started, plus sessions of any candidate record linked to them by user_id or
 * by (case-insensitive) email. Written as UNIONs instead of
 * `user_id = $1 OR candidate_id IN (...)` so each branch can use its own
 * index (idx_interview_sessions_user_created, idx_interview_sessions_candidate,
 * idx_candidates_user, idx_candidates_lower_email); UNION de-duplicates, so the
 * result set is identical to the former OR form.
 */
const OWNED_SESSIONS_CTE = `WITH linked_candidates AS (
         SELECT cd.id FROM candidates cd WHERE cd.user_id = $1
         UNION
         SELECT cd.id FROM candidates cd
         JOIN users u ON u.id = $1
         WHERE LOWER(cd.email) = LOWER(u.email)
       ),
       owned_sessions AS (
         SELECT s.id FROM interview_sessions s WHERE s.user_id = $1
         UNION
         SELECT s.id FROM interview_sessions s
         JOIN linked_candidates lc ON lc.id = s.candidate_id
       )`;

@Injectable()
export class SessionRepository extends BaseRepository {
  async create(
    input: CreateSessionInput,
    client?: PoolClient,
  ): Promise<SessionRow> {
    const sql = `
      INSERT INTO interview_sessions (user_id, job_description_id, cv_document_id, language_preference, status)
      VALUES ($1, $2, $3, $4, 'created')
      RETURNING *`;
    const values = [
      input.userId,
      input.jobDescriptionId,
      input.cvDocumentId ?? null,
      input.languagePreference,
    ];
    const result = client
      ? await this.queryWith<SessionRow>(client, sql, values)
      : await this.query<SessionRow>(sql, values);
    return result.rows[0];
  }

  async findById(sessionId: string): Promise<SessionRow | null> {
    return this.queryOne<SessionRow>(
      'SELECT * FROM interview_sessions WHERE id = $1',
      [sessionId],
    );
  }

  async findByIdOrFail(sessionId: string): Promise<SessionRow> {
    const row = await this.findById(sessionId);
    if (!row) throw new NotFoundException('Interview session not found');
    return row;
  }

  async findByIdAndUser(
    sessionId: string,
    userId: string,
  ): Promise<SessionRow | null> {
    return this.queryOne<SessionRow>(
      'SELECT * FROM interview_sessions WHERE id = $1 AND user_id = $2',
      [sessionId, userId],
    );
  }

  async findByIdAndUserOrFail(
    sessionId: string,
    userId: string,
  ): Promise<SessionRow> {
    const row = await this.findByIdAndUser(sessionId, userId);
    if (!row) throw new NotFoundException('Interview session not found');
    return row;
  }

  /** Locks a session while an answer submission is committed with its relay row. */
  async lockForAnswerSubmission(
    client: PoolClient,
    sessionId: string,
    userId: string,
  ): Promise<SessionRow | null> {
    return this.queryOneWith<SessionRow>(
      client,
      `SELECT * FROM interview_sessions
       WHERE id = $1 AND user_id = $2
       FOR UPDATE`,
      [sessionId, userId],
    );
  }

  async updateStatus(
    sessionId: string,
    status: string,
    extra?: Record<string, unknown>,
  ): Promise<SessionRow> {
    const sets = ['status = $2'];
    const values: unknown[] = [sessionId, status];
    let idx = 3;
    if (extra) {
      for (const [col, val] of Object.entries(extra)) {
        sets.push(`${col} = $${idx}`);
        values.push(val);
        idx++;
      }
    }
    const result = await this.query<SessionRow>(
      `UPDATE interview_sessions SET ${sets.join(', ')} WHERE id = $1 RETURNING *`,
      values,
    );
    return result.rows[0];
  }

  /** Atomically reserve the workflow-start transition. */
  async beginInterviewStart(
    sessionId: string,
    userId: string,
  ): Promise<SessionRow | null> {
    const result = await this.query<SessionRow>(
      `UPDATE interview_sessions
       SET status = 'starting'
       WHERE id = $1
         AND user_id = $2
         AND status IN ('created', 'system_failed')
       RETURNING *`,
      [sessionId, userId],
    );
    return result.rows[0] ?? null;
  }

  /**
   * Mark the interview live only after Temporal has acknowledged a workflow.
   * A repeated confirmer is harmless and never moves another state backwards.
   */
  async confirmInterviewStarted(
    sessionId: string,
    userId: string,
  ): Promise<SessionRow | null> {
    const result = await this.query<SessionRow>(
      `UPDATE interview_sessions
       SET status = 'interviewing',
           started_at = COALESCE(started_at, NOW()),
           last_input_at = NOW(),
           completed_at = NULL,
           last_interrupt_reason = NULL
       WHERE id = $1
         AND user_id = $2
         AND status = 'starting'
       RETURNING *`,
      [sessionId, userId],
    );
    return result.rows[0] ?? null;
  }

  async findStartingForWorkflowRecovery(limit: number): Promise<SessionRow[]> {
    const result = await this.query<SessionRow>(
      `SELECT * FROM interview_sessions
       WHERE status = 'starting'
       ORDER BY created_at ASC
       LIMIT $1`,
      [limit],
    );
    return result.rows;
  }

  /**
   * Record candidate activity on a live session (migration 47). Callers
   * throttle; terminal rows are never touched so the reaper's marker on a
   * closed session stays put.
   */
  async touchLastActivity(sessionId: string): Promise<void> {
    await this.query(
      `UPDATE interview_sessions
       SET last_activity_at = NOW()
       WHERE id = $1
         AND status IN ('starting', 'interviewing', 'paused')`,
      [sessionId],
    );
  }

  /**
   * Prescribed question count of a session (invite snapshot first, else the
   * live campaign questions), capped at the per-interview limit. Mirrors the
   * workflow's CountPrescribedQuestions; null when nothing is prescribed.
   */
  async countPrescribedQuestions(
    sessionId: string,
    cap: number,
  ): Promise<number | null> {
    const result = await this.query<{ total: number | null }>(
      `SELECT COALESCE(
                NULLIF(jsonb_array_length(COALESCE(i.questions_snapshot, '[]'::jsonb)), 0),
                NULLIF((SELECT COUNT(*) FROM campaign_questions cq
                        WHERE cq.campaign_id = s.campaign_id), 0)
              )::int AS total
       FROM interview_sessions s
       LEFT JOIN invites i ON i.id = s.invite_id
       WHERE s.id = $1`,
      [sessionId],
    );
    const total = result.rows[0]?.total;
    return total ? Math.min(Number(total), cap) : null;
  }

  /** Candidate input (speech / answer / new question) on a live interview. */
  async touchLastInput(sessionId: string): Promise<void> {
    await this.query(
      `UPDATE interview_sessions
       SET last_input_at = NOW()
       WHERE id = $1 AND status = 'interviewing'`,
      [sessionId],
    );
  }

  /**
   * Sessions with no input for `idleSeconds`: the idle watchdog pauses them.
   * Falls back through older stamps for rows written before migration 51.
   */
  async findIdleInterviewing(
    idleSeconds: number,
    limit: number,
  ): Promise<
    { id: string; user_id: string; current_question_index: number }[]
  > {
    const result = await this.query<{
      id: string;
      user_id: string;
      current_question_index: number | null;
    }>(
      `SELECT id, user_id, current_question_index
       FROM interview_sessions
       WHERE status = 'interviewing'
         AND COALESCE(last_input_at, last_activity_at, started_at, created_at)
             < NOW() - make_interval(secs => $1)
       ORDER BY COALESCE(last_input_at, last_activity_at, started_at, created_at) ASC
       LIMIT $2`,
      [idleSeconds, limit],
    );
    return result.rows.map((row) => ({
      id: row.id,
      user_id: row.user_id,
      current_question_index: row.current_question_index ?? 0,
    }));
  }

  /** Re-check one session right before pausing it (the batch may be stale). */
  async isIdleInterviewing(
    sessionId: string,
    idleSeconds: number,
  ): Promise<boolean> {
    const result = await this.query<{ idle: boolean }>(
      `SELECT (status = 'interviewing'
               AND COALESCE(last_input_at, last_activity_at, started_at, created_at)
                   < NOW() - make_interval(secs => $2)) AS idle
       FROM interview_sessions
       WHERE id = $1`,
      [sessionId, idleSeconds],
    );
    return result.rows[0]?.idle === true;
  }

  async markAwaitingMedia(sessionId: string): Promise<void> {
    await this.query(
      `UPDATE interview_sessions
       SET status = 'awaiting_media'
       WHERE id = $1
         AND status NOT IN ('system_failed','forfeited','completed','evaluating','evaluation_failed','media_failed')`,
      [sessionId],
    );
  }

  async complete(
    sessionId: string,
    durationSeconds: number,
    summary: unknown,
    coverageJson?: unknown,
    client?: PoolClient,
  ): Promise<void> {
    const sql = `
      UPDATE interview_sessions SET
        status = 'completed',
        completed_at = NOW(),
        duration_seconds = $2,
        summary = $3,
        coverage_json = COALESCE($5::jsonb, coverage_json)
      WHERE id = $4`;
    const values = [
      sessionId,
      durationSeconds,
      JSON.stringify(summary),
      sessionId,
      coverageJson ? JSON.stringify(coverageJson) : null,
    ];
    // Fix: positional params
    const fixedSql = `
      UPDATE interview_sessions SET
        status = 'completed',
        completed_at = NOW(),
        duration_seconds = $2,
        summary = $3,
        coverage_json = COALESCE($4::jsonb, coverage_json)
      WHERE id = $1`;
    const fixedValues = [
      sessionId,
      durationSeconds,
      JSON.stringify(summary),
      coverageJson ? JSON.stringify(coverageJson) : null,
    ];
    if (client) {
      await this.queryWith(client, fixedSql, fixedValues);
    } else {
      await this.query(fixedSql, fixedValues);
    }
  }

  async completeWithEvaluation(
    client: PoolClient,
    input: {
      sessionId: string;
      overallScore: number;
      durationSeconds: number;
      summary: unknown;
      coverageJson: string | null;
    },
  ): Promise<void> {
    await this.queryWith(
      client,
      `UPDATE interview_sessions
       SET status = 'completed', completed_at = NOW(), overall_score = $1,
           -- workflow-service sends 0 (omitempty): derive the duration from
           -- started_at..completed_at (= NOW() in this statement).
           duration_seconds = CASE
             WHEN $2::int > 0 THEN $2::int
             ELSE COALESCE(
               GREATEST(EXTRACT(EPOCH FROM (NOW() - started_at)), 0)::int,
               0
             )
           END,
           summary = $3,
           coverage_json = COALESCE($5::jsonb, coverage_json)
       WHERE id = $4`,
      [
        input.overallScore,
        input.durationSeconds,
        JSON.stringify(input.summary),
        input.sessionId,
        input.coverageJson,
      ],
    );
  }

  async markSystemFailed(
    sessionId: string,
    reason: string | null,
  ): Promise<{ userId: string; updated: boolean } | null> {
    const updated = await this.query<{ user_id: string }>(
      `UPDATE interview_sessions
       SET status = 'system_failed',
           completed_at = COALESCE(completed_at, NOW()),
           last_interrupt_reason = COALESCE($2, last_interrupt_reason)
       WHERE id = $1
         AND status NOT IN (
           'completed', 'forfeited', 'system_failed',
           'awaiting_media', 'evaluating', 'evaluation_failed'
         )
       RETURNING user_id`,
      [sessionId, reason],
    );
    if (updated.rowCount)
      return { userId: updated.rows[0].user_id, updated: true };

    const existing = await this.queryOne<{ user_id: string; status: string }>(
      'SELECT user_id, status FROM interview_sessions WHERE id = $1',
      [sessionId],
    );
    if (!existing) return null;
    return {
      userId: existing.user_id,
      updated: existing.status === 'system_failed',
    };
  }

  /** Count sessions for a user (for pagination). */
  async countByUser(userId: string): Promise<number> {
    const row = await this.queryOne<{ total: string }>(
      `${OWNED_SESSIONS_CTE}
       SELECT COUNT(*) AS total FROM owned_sessions`,
      [userId],
    );
    return parseInt(row?.total ?? '0', 10);
  }

  /** Paginated session list for a user. */
  async findByUser(
    userId: string,
    limit: number,
    offset: number,
  ): Promise<SessionRow[]> {
    const result = await this.query<SessionRow>(
      `${OWNED_SESSIONS_CTE}
       SELECT s.id, s.job_description_id, s.cv_document_id, s.status,
              s.started_at, s.completed_at, s.duration_seconds, s.overall_score, s.created_at,
              COALESCE(c.title, jd.title, 'Interview') AS title,
              COALESCE(o.name, 'TalentLens') AS company_name
       FROM owned_sessions owned
       JOIN interview_sessions s ON s.id = owned.id
       LEFT JOIN campaigns c ON c.id = s.campaign_id
       LEFT JOIN organizations o ON o.id = c.organization_id
       LEFT JOIN job_descriptions jd ON jd.id = s.job_description_id
       ORDER BY s.created_at DESC
       LIMIT $2 OFFSET $3`,
      [userId, limit, offset],
    );
    return result.rows;
  }

  /** Detailed session (with access check: owner OR org member via campaign). */
  async findDetailWithAccess(
    sessionId: string,
    userId: string,
  ): Promise<SessionRow | null> {
    return this.queryOne<SessionRow>(
      `SELECT s.*
       FROM interview_sessions s
       WHERE s.id = $1
         AND (
           s.user_id = $2
           OR EXISTS (
             SELECT 1 FROM campaigns c
             JOIN organization_members om ON om.org_id = c.organization_id
             WHERE c.id = s.campaign_id AND om.user_id = $2
           )
         )`,
      [sessionId, userId],
    );
  }

  /** Check if a session exists (any user). */
  async exists(sessionId: string): Promise<boolean> {
    const row = await this.queryOne<{ n: string }>(
      'SELECT 1 AS n FROM interview_sessions WHERE id = $1',
      [sessionId],
    );
    return !!row;
  }

  /** Session id + owner, for the media write-access check. */
  async findOwnerForMedia(
    sessionId: string,
  ): Promise<{ id: string; user_id: string } | null> {
    return this.queryOne<{ id: string; user_id: string }>(
      `SELECT s.id, s.user_id FROM interview_sessions s WHERE s.id = $1`,
      [sessionId],
    );
  }

  /** Session fields needed by the media read-access check. */
  async findForMediaReadAccess(sessionId: string): Promise<{
    id: string;
    user_id: string;
    campaign_id: string | null;
    status: string;
  } | null> {
    return this.queryOne(
      `SELECT s.id, s.user_id, s.campaign_id, s.status
       FROM interview_sessions s WHERE s.id = $1`,
      [sessionId],
    );
  }

  /**
   * Lock the session row and return its manifest revision (null when the
   * session does not exist). Serializes manifest finalization.
   */
  async lockMediaManifestRevision(
    client: PoolClient,
    sessionId: string,
  ): Promise<{ media_manifest_revision: number | null } | null> {
    return this.queryOneWith<{ media_manifest_revision: number | null }>(
      client,
      `SELECT media_manifest_revision FROM interview_sessions
         WHERE id = $1 FOR UPDATE`,
      [sessionId],
    );
  }

  /** Record the new manifest revision and advance to awaiting_media. */
  async applyMediaManifestRevision(
    client: PoolClient,
    sessionId: string,
    revision: number,
  ): Promise<void> {
    await this.queryWith(
      client,
      `UPDATE interview_sessions
         SET media_manifest_revision = $1,
             status = CASE
               WHEN status IN (
                 'system_failed', 'forfeited', 'completed',
                 'evaluating', 'evaluation_failed', 'media_failed'
               ) THEN status
               ELSE 'awaiting_media'
             END
         WHERE id = $2`,
      [revision, sessionId],
    );
  }

  /** First recording epoch wins: only set when still null. */
  async setRecordingStartedAtIfUnset(
    client: PoolClient,
    sessionId: string,
    recordingStartedAt: string,
  ): Promise<void> {
    await this.queryWith(
      client,
      `UPDATE interview_sessions
           SET recording_started_at = COALESCE(recording_started_at, $2::timestamptz)
           WHERE id = $1`,
      [sessionId, recordingStartedAt],
    );
  }

  /** Merge capture flags (distinct, sorted); returns the resulting flags. */
  async mergeCaptureFlags(
    client: PoolClient,
    sessionId: string,
    flags: string[],
  ): Promise<string[]> {
    const row = await this.queryOneWith<{ capture_flags: string[] | null }>(
      client,
      `UPDATE interview_sessions
         SET capture_flags = ARRAY(
           SELECT DISTINCT f FROM unnest(capture_flags || $2::text[]) AS f ORDER BY f
         )
         WHERE id = $1
         RETURNING capture_flags`,
      [sessionId, flags],
    );
    return row?.capture_flags ?? [];
  }

  /** Capture flags + recording epoch; null row when unavailable (not migrated). */
  async findCaptureState(sessionId: string): Promise<{
    capture_flags?: string[] | null;
    recording_started_at?: Date | null;
  } | null> {
    return this.queryOne<{
      capture_flags?: string[] | null;
      recording_started_at?: Date | null;
    }>(
      `SELECT capture_flags, recording_started_at
         FROM interview_sessions WHERE id = $1`,
      [sessionId],
    ).catch(() => null);
  }
}
