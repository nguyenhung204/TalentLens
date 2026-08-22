import { Injectable, Inject } from '@nestjs/common';
import { Pool } from 'pg';
import { PG_POOL } from './pg.provider';
import { SessionCompletedEvent } from './interfaces';

/**
 * Persist session.completed events (scores, feedback, lifecycle status).
 */
@Injectable()
export class SessionCompletionService {
  constructor(@Inject(PG_POOL) private readonly pool: Pool) {}

  /**
   * Handle session.completed event from Workflow Service.
   * Persists transcript (scores per question), overall_score, summary, and updates session status.
   */
  async handleSessionCompleted(event: SessionCompletedEvent): Promise<void> {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');

      // Update interview session with completion data
      const coverage = extractCoverageJson(event.summary);
      await client.query(
        `UPDATE interview_sessions
         SET status = 'completed',
             completed_at = NOW(),
             overall_score = $1,
             duration_seconds = $2,
             summary = $3,
             coverage_json = COALESCE($5::jsonb, coverage_json)
         WHERE id = $4`,
        [
          event.overall_score,
          event.duration_seconds,
          JSON.stringify(event.summary),
          event.sessionId,
          coverage,
        ],
      );

      if (coverage) {
        const run = await client.query(
          `INSERT INTO evaluation_runs (session_id, status, started_at, completed_at)
           SELECT $1, 'completed', NOW(), NOW()
           WHERE NOT EXISTS (
             SELECT 1 FROM evaluation_runs
             WHERE session_id = $1 AND status = 'completed'
           )
           RETURNING id`,
          [event.sessionId],
        );
        const runId = run.rows[0]?.id as string | undefined;
        if (runId && event.scores?.length) {
          for (const scoreEntry of event.scores) {
            await client.query(
              `INSERT INTO evaluation_results
                 (run_id, session_id, question_index, score, feedback)
               VALUES ($1, $2, $3, $4, $5::jsonb)
               ON CONFLICT (run_id, question_index) DO UPDATE SET
                 score = EXCLUDED.score,
                 feedback = EXCLUDED.feedback`,
              [
                runId,
                event.sessionId,
                scoreEntry.question_index,
                scoreEntry.score,
                JSON.stringify(scoreEntry.feedback ?? {}),
              ],
            );
          }
        }
      }

      // Persist/update scores and feedback for each question
      if (event.scores && event.scores.length > 0) {
        for (const scoreEntry of event.scores) {
          // Try to update existing QA entry; if not found, insert new one
          const updateResult = await client.query(
            `UPDATE interview_qa
             SET score = $1,
                 feedback = $2,
                 answer_text = COALESCE(NULLIF($5, ''), answer_text),
                 question_text = COALESCE(NULLIF($6, ''), question_text),
                 answer_summary = COALESCE($7, answer_summary),
                 expected_answer_fit = COALESCE($8, expected_answer_fit),
                 semantic_match = COALESCE($9::jsonb, semantic_match),
                 expected_concepts = COALESCE($10::jsonb, expected_concepts)
             WHERE session_id = $3 AND question_index = $4`,
            [
              scoreEntry.score,
              JSON.stringify(scoreEntry.feedback ?? {}),
              event.sessionId,
              scoreEntry.question_index,
              scoreEntry.answer_text ?? '',
              scoreEntry.question_text ?? '',
              extractAnswerSummary(scoreEntry.feedback),
              extractExpectedAnswerFit(scoreEntry.feedback),
              extractSemanticMatchJson(scoreEntry.feedback),
              extractExpectedConceptsJson(scoreEntry.expected_concepts),
            ],
          );

          // If no existing row for this question_index, insert a new one
          if (updateResult.rowCount === 0) {
            await client.query(
              `INSERT INTO interview_qa (
                 session_id, question_index, question_text, answer_text,
                 score, feedback, answer_summary, expected_answer_fit, semantic_match,
                 expected_concepts
               )
               VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9::jsonb, $10::jsonb)`,
              [
                event.sessionId,
                scoreEntry.question_index,
                scoreEntry.question_text,
                scoreEntry.answer_text,
                scoreEntry.score,
                JSON.stringify(scoreEntry.feedback ?? {}),
                extractAnswerSummary(scoreEntry.feedback),
                extractExpectedAnswerFit(scoreEntry.feedback),
                extractSemanticMatchJson(scoreEntry.feedback),
                extractExpectedConceptsJson(scoreEntry.expected_concepts),
              ],
            );
          }
        }
      }

      // Keep HR invite and campaign-candidate lifecycle in sync.
      await client.query(
        `UPDATE invites SET status = 'COMPLETED'
         WHERE session_id = $1 AND status = 'IN_PROGRESS'`,
        [event.sessionId],
      );
      await client.query(
        `UPDATE campaign_candidates cc SET status = 'COMPLETED'
         FROM interview_sessions s
         WHERE s.id = $1
           AND cc.campaign_id = s.campaign_id
           AND cc.candidate_id = s.candidate_id`,
        [event.sessionId],
      );

      await client.query('COMMIT');
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  }

  /**
   * Mark a session as system_failed when the Temporal workflow aborts
   * (e.g. AI service unavailable). Does NOT mark invite/candidate COMPLETED —
   * the candidate should be able to retry; HR must see a failed attempt, not a
   * successful interview.
   *
   * Idempotent: terminal success statuses are left untouched.
   */
  async markSystemFailed(
    sessionId: string,
    detail: { step?: string; phase?: string; error?: string },
  ): Promise<{ userId: string; updated: boolean } | null> {
    const reason = [
      detail.phase && `phase=${detail.phase}`,
      detail.step && `step=${detail.step}`,
      detail.error,
    ]
      .filter(Boolean)
      .join('; ')
      .slice(0, 500);

    const result = await this.pool.query(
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
      [sessionId, reason || null],
    );

    if (result.rowCount && result.rowCount > 0) {
      return { userId: result.rows[0].user_id as string, updated: true };
    }

    // Already terminal — still return userId so WS can notify reconnecting clients.
    const existing = await this.pool.query(
      `SELECT user_id, status FROM interview_sessions WHERE id = $1`,
      [sessionId],
    );
    if (existing.rows.length === 0) {
      return null;
    }
    return {
      userId: existing.rows[0].user_id as string,
      updated: existing.rows[0].status === 'system_failed',
    };
  }
}

const EXPECTED_FIT_VALUES = new Set([
  'strong_match',
  'partial_match',
  'weak_match',
  'no_match',
]);

function extractAnswerSummary(
  feedback: Record<string, unknown> | undefined,
): string | null {
  if (!feedback) return null;
  const value = feedback.answer_summary ?? feedback.answerSummary;
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed || null;
}

function extractExpectedAnswerFit(
  feedback: Record<string, unknown> | undefined,
): string | null {
  if (!feedback) return null;
  const raw = feedback.expected_answer_fit ?? feedback.expectedAnswerFit;
  if (typeof raw !== 'string') return null;
  const normalized = raw.trim().toLowerCase().replace(/[\s-]+/g, '_');
  return EXPECTED_FIT_VALUES.has(normalized) ? normalized : null;
}

function extractCoverageJson(
  summary: Record<string, unknown> | undefined,
): string | null {
  if (!summary) return null;
  const raw = summary.coverage ?? summary.Coverage;
  const items = Array.isArray(raw)
    ? raw
    : raw && typeof raw === 'object' && Array.isArray((raw as { items?: unknown }).items)
      ? ((raw as { items: unknown[] }).items)
      : [];
  if (items.length === 0) return null;
  const overall =
    summary.overallScore ?? summary.overall_score ?? summary.overallScore;
  return JSON.stringify({
    overall_score: typeof overall === 'number' ? overall : undefined,
    items,
  });
}

function extractExpectedConceptsJson(concepts: string[] | undefined): string | null {
  if (!concepts || concepts.length === 0) return null;
  return JSON.stringify(concepts);
}

function extractSemanticMatchJson(
  feedback: Record<string, unknown> | undefined,
): string | null {
  if (!feedback) return null;
  const raw = feedback.semantic_match ?? feedback.semanticMatch;
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const obj = raw as Record<string, unknown>;
  const matched = Array.isArray(obj.matched_concepts)
    ? obj.matched_concepts
    : Array.isArray(obj.matchedConcepts)
      ? obj.matchedConcepts
      : [];
  const missing = Array.isArray(obj.missing_concepts)
    ? obj.missing_concepts
    : Array.isArray(obj.missingConcepts)
      ? obj.missingConcepts
      : [];
  const hrNotesRaw = obj.hr_notes ?? obj.hrNotes ?? obj.notes;
  return JSON.stringify({
    matched_concepts: matched.map(String),
    missing_concepts: missing.map(String),
    hr_notes: typeof hrNotesRaw === 'string' ? hrNotesRaw : '',
  });
}
