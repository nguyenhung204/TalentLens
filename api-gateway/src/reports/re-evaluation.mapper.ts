import type { EvaluateSessionResponse } from '../grpc-client/ai-call.types';
import type { EvaluationTurn } from './evaluation-input.builder';

/** Pure mapping of an ai-service EvaluateSession response onto DB payloads. */
const ERROR_MESSAGE_MAX = 500;
const EXPECTED_FIT_VALUES = new Set([
  'strong_match',
  'partial_match',
  'weak_match',
  'no_match',
]);

type PerQuestion = NonNullable<EvaluateSessionResponse['perQuestion']>[number];

export interface QuestionPersistPayload {
  semantic: {
    matched_concepts: string[];
    missing_concepts: string[];
    hr_notes: string;
  } | null;
  fit: string | null;
  feedback: Record<string, unknown>;
}

export function buildQuestionPayload(
  entry: PerQuestion,
  runId: string,
  reEvaluatedAt: string,
): QuestionPersistPayload {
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
  const feedback = {
    strengths: entry.strengths ?? [],
    weaknesses: entry.weaknesses ?? [],
    improvementSuggestions: entry.improvementSuggestions ?? [],
    answer_summary: entry.answerSummary ?? '',
    expected_answer_fit: entry.expectedAnswerFit ?? '',
    semantic_match: semantic,
    re_evaluated_at: reEvaluatedAt,
    re_evaluation_run_id: runId,
  };
  return { semantic, fit: normalizeFit(entry.expectedAnswerFit), feedback };
}

export function buildSessionPayload(
  response: EvaluateSessionResponse,
  runId: string,
  reEvaluatedAt: string,
): { summaryJson: string; coverageJson: string | null } {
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
    reEvaluationRunId: runId,
  };
  const coverageJson =
    coverage.length > 0
      ? JSON.stringify({
          overall_score: response.overallScore,
          items: coverage,
        })
      : null;
  return { summaryJson: JSON.stringify(summary), coverageJson };
}

export function resolveQuestionIndex(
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

export function normalizeFit(raw: string | undefined): string | null {
  if (!raw) return null;
  const normalized = raw
    .trim()
    .toLowerCase()
    .replace(/[\s-]+/g, '_');
  return EXPECTED_FIT_VALUES.has(normalized) ? normalized : null;
}

export function errorMessage(error: unknown): string {
  const raw = error instanceof Error ? error.message : String(error);
  return raw.slice(0, ERROR_MESSAGE_MAX);
}
