import { Injectable } from '@nestjs/common';
import {
  InterviewLifecycleRepository,
  InterviewQARepository,
  SessionRepository,
  TransactionManager,
} from '../database';
import { SessionCompletedEvent } from './interfaces';

/** Persists session.completed events (scores, feedback and lifecycle state). */
@Injectable()
export class SessionCompletionService {
  constructor(
    private readonly tx: TransactionManager,
    private readonly sessions: SessionRepository,
    private readonly qa: InterviewQARepository,
    private readonly lifecycle: InterviewLifecycleRepository,
  ) {}

  /**
   * All database effects of a completion event are one transaction. Repository
   * methods make duplicate delivery converge through database UPSERTs/guards.
   */
  async handleSessionCompleted(event: SessionCompletedEvent): Promise<void> {
    await this.tx.execute(async (client) => {
      const coverage = extractCoverageJson(event.summary);
      await this.sessions.completeWithEvaluation(client, {
        sessionId: event.sessionId,
        overallScore: event.overall_score,
        durationSeconds: event.duration_seconds,
        summary: event.summary,
        coverageJson: coverage,
      });

      let runId: string | null = null;
      if (coverage) {
        runId = await this.lifecycle.createCompletedEvaluationRun(
          client,
          event.sessionId,
        );
      }

      for (const scoreEntry of event.scores ?? []) {
        const feedback = scoreEntry.feedback ?? {};
        await this.qa.upsertCompletionEvaluation(client, {
          sessionId: event.sessionId,
          questionIndex: scoreEntry.question_index,
          questionText: scoreEntry.question_text,
          answerText: scoreEntry.answer_text,
          score: scoreEntry.score,
          feedback,
          answerSummary: extractAnswerSummary(feedback),
          expectedAnswerFit: extractExpectedAnswerFit(feedback),
          semanticMatchJson: extractSemanticMatchJson(feedback),
          expectedConceptsJson: extractExpectedConceptsJson(
            scoreEntry.expected_concepts,
          ),
        });
        if (runId) {
          await this.lifecycle.upsertEvaluationResult(client, {
            runId,
            sessionId: event.sessionId,
            questionIndex: scoreEntry.question_index,
            score: scoreEntry.score,
            feedback,
          });
        }
      }

      await this.lifecycle.markCampaignCompleted(client, event.sessionId);
    });
  }

  /**
   * Mark a Temporal-aborted session as system_failed. Success and evaluation
   * terminal states remain immutable, so a late failure cannot erase a result.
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
    return this.sessions.markSystemFailed(sessionId, reason || null);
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
  return typeof value === 'string' ? value.trim() || null : null;
}

function extractExpectedAnswerFit(
  feedback: Record<string, unknown> | undefined,
): string | null {
  if (!feedback) return null;
  const raw = feedback.expected_answer_fit ?? feedback.expectedAnswerFit;
  if (typeof raw !== 'string') return null;
  const normalized = raw
    .trim()
    .toLowerCase()
    .replace(/[\s-]+/g, '_');
  return EXPECTED_FIT_VALUES.has(normalized) ? normalized : null;
}

function extractCoverageJson(
  summary: Record<string, unknown> | undefined,
): string | null {
  if (!summary) return null;
  const raw = summary.coverage ?? summary.Coverage;
  const items = Array.isArray(raw)
    ? raw
    : raw &&
        typeof raw === 'object' &&
        Array.isArray((raw as { items?: unknown }).items)
      ? (raw as { items: unknown[] }).items
      : [];
  if (items.length === 0) return null;
  const overall = summary.overallScore ?? summary.overall_score;
  return JSON.stringify({
    overall_score: typeof overall === 'number' ? overall : undefined,
    items,
  });
}

function extractExpectedConceptsJson(
  concepts: string[] | undefined,
): string | null {
  return concepts?.length ? JSON.stringify(concepts) : null;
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
  const hrNotes = obj.hr_notes ?? obj.hrNotes ?? obj.notes;
  return JSON.stringify({
    matched_concepts: matched.map(String),
    missing_concepts: missing.map(String),
    hr_notes: typeof hrNotes === 'string' ? hrNotes : '',
  });
}
