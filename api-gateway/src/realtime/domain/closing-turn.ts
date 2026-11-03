import { toMainListeningQuestionId } from './listening-question';

/** A pending question that ends the interview (closing topic / `-closing` id). */
export function isClosingQuestion(pending: {
  topic?: string;
  questionId: string;
}): boolean {
  return (
    (pending.topic ?? '').toLowerCase() === 'closing' ||
    toMainListeningQuestionId(pending.questionId)
      .toLowerCase()
      .endsWith('-closing')
  );
}

/** Text-speed estimate of how long the closing phrase takes to play. */
export function estimateClosingTtlMs(text: string): number {
  return Math.max(2500, text.split(/\s+/).filter(Boolean).length * 420) + 3000;
}
