import {
  BadRequestException,
  ConflictException,
  Injectable,
  Logger,
  OnModuleDestroy,
} from '@nestjs/common';
import type { PoolClient } from 'pg';
import { DatabaseService, TransactionManager } from '../database';
import { ReportAccessService } from './report-access.service';
import { GrpcClientService } from '../grpc-client/grpc-client.service';
import type { EvaluateSessionResponse } from '../grpc-client/ai-call.types';
import {
  buildEvaluationTurnsFromRows,
  hasAnsweredTurn,
  resolveExpectedAnswer,
  type EvaluationQaRow,
  type EvaluationTurn,
} from './evaluation-input.builder';

/** A run still "running" after this long died with its gateway pod. */
export const RE_EVALUATION_STALE_MINUTES = 10;
const ERROR_MESSAGE_MAX = 500;
/** Sessions whose transcript can be re-scored. */
const RE_EVALUABLE_STATUSES = new Set(['completed', 'evaluation_failed']);
const EXPECTED_FIT_VALUES = new Set([
  'strong_match',
  'partial_match',
  'weak_match',
  'no_match',
]);

export interface ReEvaluationStarted {
  run_id: string;
  status: 'running';
  started_at: Date;
}

interface RunContext {
  runId: string;
  sessionId: string;
  organizationId: string | null;
  userId: string;
}

/**
 * HR-requested re-evaluation (contract P6). Reuses the evaluation path the
 * interview workflow runs at closeout — ai-service `EvaluateSession` over the
 * full transcript — but reads the *current* (possibly corrected) answers from
 * `interview_qa`. It does not re-emit `session.completed`: that event also
 * drives candidate mail and the integrity worker, which must not run twice.
 *
 * Concurrency: one running run per session, enforced by the partial unique
 * index `ux_evaluation_runs_session_running` (409 on a double click).
 */
@Injectable()
export class ReportReEvaluationService implements OnModuleDestroy {
  private readonly logger = new Logger(ReportReEvaluationService.name);
  private readonly inFlight = new Map<string, Promise<void>>();

  constructor(
    private readonly db: DatabaseService,
    private readonly tx: TransactionManager,
    private readonly access: ReportAccessService,
    private readonly grpc: GrpcClientService,
  ) {}

  async onModuleDestroy(): Promise<void> {
    // Runs cannot survive the process; fail them now instead of leaving them
    // "running" until the stale window lets HR retry.
    const ids = [...this.inFlight.keys()];
    if (ids.length === 0) return;
    await this.db
      .query(
        `UPDATE evaluation_runs
         SET status = 'failed', completed_at = NOW(),
             error_message = 'Gateway restarted during re-evaluation'
         WHERE id = ANY($1::uuid[]) AND status = 'running'`,
        [ids],
      )
      .catch(() => undefined);
  }

  async request(
    userId: string,
    sessionId: string,
    viewer: { platformAdmin?: boolean } = {},
  ): Promise<ReEvaluationStarted> {
    const access = await this.access.load(userId, sessionId, {
      platformAdmin: viewer.platformAdmin,
      operation: 're_evaluate',
    });
    if (!RE_EVALUABLE_STATUSES.has(access.status)) {
      throw new BadRequestException(
        `Session ${sessionId} cannot be re-evaluated in status ${access.status}`,
      );
    }

    const started = await this.tx.execute(async (client) => {
      await client.query(
        `UPDATE evaluation_runs
         SET status = 'failed', completed_at = NOW(),
             error_message = COALESCE(error_message, 'Timed out (stale run)')
         WHERE session_id = $1 AND status = 'running'
           AND started_at < NOW() - ($2 || ' minutes')::interval`,
        [sessionId, String(RE_EVALUATION_STALE_MINUTES)],
      );
      const running = await client.query(
        `SELECT 1 FROM evaluation_runs WHERE session_id = $1 AND status = 'running'`,
        [sessionId],
      );
      if ((running.rowCount ?? 0) > 0) throw reEvaluationConflict(sessionId);
      let inserted;
      try {
        inserted = await client.query<{ id: string; started_at: Date }>(
          `INSERT INTO evaluation_runs
             (session_id, status, started_at, run_trigger, requested_by)
           VALUES ($1, 'running', NOW(), 're_evaluation', $2)
           RETURNING id, started_at`,
          [sessionId, userId],
        );
      } catch (error) {
        if ((error as { code?: string }).code === '23505') {
          throw reEvaluationConflict(sessionId);
        }
        throw error;
      }
      const run = inserted.rows[0];
      await writeAudit(
        client,
        access.organizationId,
        userId,
        sessionId,
        're_evaluation_requested',
        {
          run_id: run.id,
        },
      );
      return run;
    });

    const context: RunContext = {
      runId: started.id,
      sessionId,
      organizationId: access.organizationId,
      userId,
    };
    const job = this.execute(context).finally(() => {
      this.inFlight.delete(context.runId);
    });
    this.inFlight.set(context.runId, job);
    return {
      run_id: started.id,
      status: 'running',
      started_at: started.started_at,
    };
  }

  /** Resolves when a run started by this process settles (tests, shutdown). */
  async waitForRun(runId: string): Promise<void> {
    await this.inFlight.get(runId);
  }

  private async execute(context: RunContext): Promise<void> {
    try {
      const { turns, jdText, language } = await this.loadInputs(
        context.sessionId,
      );
      if (!hasAnsweredTurn(turns)) {
        throw new Error('No answered questions to evaluate');
      }
      const response = await this.grpc.callEvaluateSession({
        sessionId: context.sessionId,
        jobDescriptionText: jdText,
        competencies: [],
        turns,
        languagePreference: language,
      });
      await this.persist(context, turns, response);
      this.logger.log(
        `Re-evaluation completed session=${context.sessionId} run=${context.runId}`,
      );
    } catch (error) {
      const message = errorMessage(error);
      this.logger.warn(
        `Re-evaluation failed session=${context.sessionId} run=${context.runId}: ${message}`,
      );
      await this.markFailed(context, message);
    }
  }

  /**
   * Same input as interview closeout: every question row (unanswered ones
   * included), the follow-up exchanges and question id closeout stored in
   * feedback.evaluation_input, STT low-confidence spans unless HR corrected
   * the text, and the campaign / invite expected answer per question.
   */
  private async loadInputs(sessionId: string): Promise<{
    turns: EvaluationTurn[];
    jdText: string;
    language: string;
  }> {
    const [qa, session] = await Promise.all([
      this.db.query<EvaluationQaRow>(
        `SELECT question_index, question_text, answer_text, expected_concepts,
                feedback, answer_text_corrected_at IS NOT NULL AS corrected
         FROM interview_qa
         WHERE session_id = $1 AND question_index > 0
         ORDER BY question_index`,
        [sessionId],
      ),
      this.db.query<{
        language_preference: string | null;
        description_text: string | null;
        questions_snapshot: unknown;
      }>(
        `SELECT s.language_preference, jd.description_text, i.questions_snapshot
         FROM interview_sessions s
         LEFT JOIN job_descriptions jd ON jd.id = s.job_description_id
         LEFT JOIN invites i ON i.id = s.invite_id
         WHERE s.id = $1`,
        [sessionId],
      ),
    ]);
    const campaign = await this.db.query<{ expected_answer: string | null }>(
      `SELECT cq.expected_answer
       FROM interview_sessions s
       JOIN campaign_questions cq ON cq.campaign_id = s.campaign_id
       WHERE s.id = $1
       ORDER BY cq.sort_order ASC, cq.created_at ASC`,
      [sessionId],
    );
    const snapshot = session.rows[0]?.questions_snapshot ?? null;
    const campaignExpected = (campaign.rows ?? []).map(
      (row) => row.expected_answer,
    );
    const expectedAnswers = new Map<number, string>();
    for (const row of qa.rows) {
      const index = Number(row.question_index);
      expectedAnswers.set(
        index,
        resolveExpectedAnswer(index, snapshot, campaignExpected),
      );
    }
    return {
      turns: buildEvaluationTurnsFromRows(qa.rows, expectedAnswers),
      jdText: session.rows[0]?.description_text ?? '',
      language: session.rows[0]?.language_preference ?? 'en',
    };
  }

  private async persist(
    context: RunContext,
    turns: EvaluationTurn[],
    response: EvaluateSessionResponse,
  ): Promise<void> {
    const reEvaluatedAt = new Date().toISOString();
    await this.tx.execute(async (client) => {
      for (const entry of response.perQuestion ?? []) {
        const questionIndex = resolveQuestionIndex(entry, turns);
        if (questionIndex == null) continue;
        const semantic = entry.semanticMatch
          ? {
              matched_concepts: (entry.semanticMatch.matchedConcepts ?? []).map(
                String,
              ),
              missing_concepts: (entry.semanticMatch.missingConcepts ?? []).map(
                String,
              ),
              hr_notes: entry.semanticMatch.hrNotes ?? '',
            }
          : null;
        const fit = normalizeFit(entry.expectedAnswerFit);
        const feedback = {
          strengths: entry.strengths ?? [],
          weaknesses: entry.weaknesses ?? [],
          improvementSuggestions: entry.improvementSuggestions ?? [],
          answer_summary: entry.answerSummary ?? '',
          expected_answer_fit: entry.expectedAnswerFit ?? '',
          semantic_match: semantic,
          re_evaluated_at: reEvaluatedAt,
          re_evaluation_run_id: context.runId,
        };
        // `||` keeps keys this pass does not own (feedback.stt, proctor
        // signals, transcript_source...).
        await client.query(
          `UPDATE interview_qa
           SET score = $3,
               feedback = COALESCE(feedback, '{}'::jsonb) || $4::jsonb,
               answer_summary = COALESCE(NULLIF($5, ''), answer_summary),
               expected_answer_fit = COALESCE($6, expected_answer_fit),
               semantic_match = COALESCE($7::jsonb, semantic_match)
           WHERE session_id = $1 AND question_index = $2`,
          [
            context.sessionId,
            questionIndex,
            entry.score,
            JSON.stringify(feedback),
            entry.answerSummary ?? '',
            fit,
            semantic ? JSON.stringify(semantic) : null,
          ],
        );
        await client.query(
          `INSERT INTO evaluation_results (run_id, session_id, question_index, score, feedback)
           VALUES ($1, $2, $3, $4, $5::jsonb)
           ON CONFLICT (run_id, question_index) DO UPDATE SET
             score = EXCLUDED.score, feedback = EXCLUDED.feedback`,
          [
            context.runId,
            context.sessionId,
            questionIndex,
            entry.score,
            JSON.stringify(feedback),
          ],
        );
      }

      const coverage = (response.coverage ?? []).map((item) => ({
        concept: item.concept,
        status: item.status,
        quote: item.quote || undefined,
        source_question_index: item.sourceQuestionIndex,
        assigned_question_index: item.assignedQuestionIndex,
        start_ms: Number(item.startMs) || undefined,
        end_ms: Number(item.endMs) || undefined,
      }));
      const summary = {
        overallScore: response.overallScore,
        performanceRating: response.performanceRating ?? '',
        summaryText: response.summaryText ?? '',
        strengths: response.strengths ?? [],
        areasForImprovement: response.areasForImprovement ?? [],
        recommendations: response.recommendations ?? [],
        coverage,
        reEvaluatedAt,
        reEvaluationRunId: context.runId,
      };
      const coverageJson =
        coverage.length > 0
          ? JSON.stringify({
              overall_score: response.overallScore,
              items: coverage,
            })
          : null;
      await client.query(
        `UPDATE interview_sessions
         SET overall_score = $2,
             summary = COALESCE(summary, '{}'::jsonb) || $3::jsonb,
             coverage_json = COALESCE($4::jsonb, coverage_json),
             status = CASE WHEN status = 'evaluation_failed' THEN 'completed' ELSE status END,
             completed_at = COALESCE(completed_at, NOW())
         WHERE id = $1`,
        [
          context.sessionId,
          response.overallScore,
          JSON.stringify(summary),
          coverageJson,
        ],
      );
      await client.query(
        `UPDATE evaluation_runs
         SET status = 'completed', completed_at = NOW(), error_message = NULL
         WHERE id = $1`,
        [context.runId],
      );
      await writeAudit(
        client,
        context.organizationId,
        context.userId,
        context.sessionId,
        're_evaluation_completed',
        {
          run_id: context.runId,
          overall_score: response.overallScore,
        },
      );
    });
  }

  private async markFailed(
    context: RunContext,
    message: string,
  ): Promise<void> {
    try {
      await this.tx.execute(async (client) => {
        await client.query(
          `UPDATE evaluation_runs
           SET status = 'failed', completed_at = NOW(), error_message = $2
           WHERE id = $1`,
          [context.runId, message],
        );
        await writeAudit(
          client,
          context.organizationId,
          context.userId,
          context.sessionId,
          're_evaluation_failed',
          {
            run_id: context.runId,
            error: message,
          },
        );
      });
    } catch (error) {
      this.logger.error(
        `Could not mark re-evaluation run ${context.runId} failed: ${errorMessage(error)}`,
      );
    }
  }
}

function reEvaluationConflict(sessionId: string): ConflictException {
  return new ConflictException(
    `A re-evaluation is already running for session ${sessionId}`,
  );
}

async function writeAudit(
  client: PoolClient,
  organizationId: string | null,
  userId: string,
  sessionId: string,
  action: string,
  payload: Record<string, unknown>,
): Promise<void> {
  await client.query(
    `INSERT INTO audit_logs
       (organization_id, actor_user_id, action, entity_type, entity_id, payload)
     VALUES ($1, $2, $3, 'interview_session', $4, $5::jsonb)`,
    [organizationId, userId, action, sessionId, JSON.stringify(payload)],
  );
}

function resolveQuestionIndex(
  entry: { questionIndex: number; questionId: string },
  turns: EvaluationTurn[],
): number | null {
  if (
    entry.questionIndex > 0 &&
    turns.some((turn) => turn.questionIndex === entry.questionIndex)
  ) {
    return entry.questionIndex;
  }
  const byId = turns.find((turn) => turn.questionId === entry.questionId);
  return byId ? byId.questionIndex : null;
}

function normalizeFit(raw: string | undefined): string | null {
  if (!raw) return null;
  const normalized = raw
    .trim()
    .toLowerCase()
    .replace(/[\s-]+/g, '_');
  return EXPECTED_FIT_VALUES.has(normalized) ? normalized : null;
}

function errorMessage(error: unknown): string {
  const raw = error instanceof Error ? error.message : String(error);
  return raw.slice(0, ERROR_MESSAGE_MAX);
}
