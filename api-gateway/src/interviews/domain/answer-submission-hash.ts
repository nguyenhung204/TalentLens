import { createHash } from 'crypto';

export interface AnswerSubmissionFingerprint {
  question_id: string;
  turn_id: string;
  question_index: number;
  question_text: string;
  answer_text: string;
  answer_audio_path?: string | null;
  answer_duration_ms?: number | null;
  answer_start_ms?: number | null;
}

/**
 * Stable hash used to detect a submission_id reused with a different payload.
 * answer_start_ms is hashed only when sent so retries from older clients keep
 * their original hash.
 */
export function hashAnswerSubmission(
  answer: AnswerSubmissionFingerprint,
): string {
  return createHash('sha256')
    .update(
      JSON.stringify({
        questionId: answer.question_id,
        turnId: answer.turn_id,
        questionIndex: answer.question_index,
        questionText: answer.question_text,
        answerText: answer.answer_text,
        answerAudioPath: answer.answer_audio_path ?? '',
        answerDurationMs: answer.answer_duration_ms ?? 0,
        ...(answer.answer_start_ms != null
          ? { answerStartMs: answer.answer_start_ms }
          : {}),
      }),
    )
    .digest('hex');
}
