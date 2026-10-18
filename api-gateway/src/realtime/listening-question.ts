/**
 * Soft-turn IDs are `{mainId}-encourage|clarify|redirect|followup|confirm-{n}`.
 * Mic assembly and interview_qa attach must use the main question id.
 */
const SOFT_TURN_SUFFIX_RE =
  /-(?:encourage|clarify|redirect|followup|confirm|meta|repeat|hold)-\d+$/i;

export function toMainListeningQuestionId(questionId: string): string {
  return (questionId || '').trim().replace(SOFT_TURN_SUFFIX_RE, '');
}

/** Greeting / closing turns must not open a mic assembly window. */
export function isNonAnswerListeningId(questionId: string): boolean {
  const id = toMainListeningQuestionId(questionId).toLowerCase();
  return id === 'greeting' || id.endsWith('-closing');
}
