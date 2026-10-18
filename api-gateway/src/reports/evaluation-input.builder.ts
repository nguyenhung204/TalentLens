import type { EvaluateSessionTurn } from '../grpc-client/ai-call.types';

/**
 * Evaluation input built from `interview_qa`, mirroring workflow-service
 * `buildSessionEvaluationTurns` (evaluate_session_activity.go). Interview
 * closeout persists everything it evaluated into these rows
 * (`feedback.evaluation_input` holds the question id and the follow-up
 * exchanges), so an HR re-evaluation that reads them sends the evaluator the
 * same request closeout did. The golden fixture
 * `workflow-service/internal/workflow/testdata/evaluation_input_golden.json`
 * is asserted by both implementations.
 */

export interface EvaluationExchange {
  kind: string;
  prompt: string;
  answer: string;
}

/** ai_service.SessionEvaluationTurn including the R4-H fields. */
export interface EvaluationTurn extends EvaluateSessionTurn {
  exchanges: EvaluationExchange[];
  lowConfidenceSegments: string[];
  answerCorrected: boolean;
}

export interface EvaluationQaRow {
  question_index: number;
  question_text: string | null;
  answer_text: string | null;
  expected_concepts: unknown;
  feedback: unknown;
  corrected: boolean | null;
}

interface StoredEvaluationInput {
  questionId?: unknown;
  exchanges?: unknown;
}

interface StoredFeedback {
  evaluation_input?: StoredEvaluationInput;
  stt?: { segments?: unknown };
}

export function buildEvaluationTurnsFromRows(
  rows: EvaluationQaRow[],
  expectedAnswers: Map<number, string>,
): EvaluationTurn[] {
  return rows
    .filter((row) => Number(row.question_index) > 0)
    .sort((a, b) => Number(a.question_index) - Number(b.question_index))
    .map((row) => {
      const index = Number(row.question_index);
      const feedback = parseObject(row.feedback) as StoredFeedback;
      const stored = feedback.evaluation_input ?? {};
      const storedId =
        typeof stored.questionId === 'string' ? stored.questionId.trim() : '';
      const corrected = row.corrected === true;
      return {
        questionIndex: index,
        questionId: storedId || `hr-q-${index}`,
        questionText: (row.question_text ?? '').trim(),
        answerText: (row.answer_text ?? '').trim(),
        expectedConcepts: toStringArray(row.expected_concepts)
          .map((concept) => concept.trim())
          .filter(Boolean),
        expectedAnswer: (expectedAnswers.get(index) ?? '').trim(),
        exchanges: readExchanges(stored.exchanges),
        lowConfidenceSegments: corrected
          ? []
          : readLowConfidence(feedback.stt?.segments),
        answerCorrected: corrected,
      };
    });
}

export function hasAnsweredTurn(turns: EvaluationTurn[]): boolean {
  return turns.some(
    (turn) =>
      turn.answerText.length > 0 ||
      turn.exchanges.some((exchange) => exchange.answer.length > 0),
  );
}

/**
 * Campaign-specific expected answer for a question, resolved exactly like
 * workflow-service `HydrateSessionContext`: the invite's questions_snapshot
 * item `index - 1` when present, otherwise the campaign question at that
 * position (sort_order, created_at). Never the system bank sample.
 */
export function resolveExpectedAnswer(
  questionIndex: number,
  snapshot: unknown,
  campaignExpected: Array<string | null>,
): string {
  const bankIndex = questionIndex - 1;
  if (bankIndex < 0) return '';
  const items = toArray(snapshot);
  if (items.length > 0 && bankIndex < items.length) {
    const item = items[bankIndex] as { expected_answer?: unknown } | null;
    return typeof item?.expected_answer === 'string'
      ? item.expected_answer
      : '';
  }
  return campaignExpected[bankIndex] ?? '';
}

function readExchanges(value: unknown): EvaluationExchange[] {
  return toArray(value)
    .map((raw) => {
      const item = (raw ?? {}) as Record<string, unknown>;
      const kind = typeof item.kind === 'string' ? item.kind.trim() : '';
      return {
        kind: kind || 'main',
        prompt: typeof item.prompt === 'string' ? item.prompt.trim() : '',
        answer: typeof item.answer === 'string' ? item.answer.trim() : '',
      };
    })
    .filter((exchange) => exchange.prompt !== '' || exchange.answer !== '');
}

function readLowConfidence(value: unknown): string[] {
  const out: string[] = [];
  for (const raw of toArray(value)) {
    const segment = (raw ?? {}) as Record<string, unknown>;
    const text = typeof segment.text === 'string' ? segment.text.trim() : '';
    if (segment.lowConfidence !== true || !text || out.includes(text)) continue;
    out.push(text);
  }
  return out;
}

function parseObject(value: unknown): Record<string, unknown> {
  if (typeof value === 'string') {
    try {
      return parseObject(JSON.parse(value));
    } catch {
      return {};
    }
  }
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function toArray(value: unknown): unknown[] {
  if (Array.isArray(value)) return value;
  if (typeof value === 'string') {
    try {
      return toArray(JSON.parse(value));
    } catch {
      return [];
    }
  }
  return [];
}

function toStringArray(value: unknown): string[] {
  return toArray(value)
    .filter((item) => item != null)
    .map(String);
}
