import type { SessionQuestion } from '@/types/session';

/**
 * Same-tab persistence of the last acknowledged interview question, plus the
 * ack check for lifecycle signals. Pure browser helpers used by
 * useInterviewSession.
 */

export function assertCandidateEventAcknowledged(
  ack: unknown,
  eventType: 'joined' | 'ready',
): void {
  if (
    typeof ack === 'object' &&
    ack !== null &&
    'acknowledged' in ack &&
    (ack as { acknowledged?: unknown }).acknowledged === true
  ) {
    return;
  }

  const reason =
    typeof ack === 'object' && ack !== null && 'error' in ack
      ? (ack as { error?: unknown }).error
      : undefined;
  throw new Error(
    `Interview workflow did not acknowledge ${eventType}${typeof reason === 'string' ? `: ${reason}` : ''}`,
  );
}

function persistedQuestionKey(sessionId: string): string {
  return `interview:current-question:${sessionId}`;
}

export function persistQuestion(sessionId: string, question: SessionQuestion): void {
  try {
    window.sessionStorage.setItem(
      persistedQuestionKey(sessionId),
      JSON.stringify(question),
    );
  } catch {
    // Best-effort: quota exceeded / storage disabled only loses reload recovery.
  }
}

export function readPersistedQuestion(sessionId: string): SessionQuestion | null {
  try {
    const raw = window.sessionStorage.getItem(persistedQuestionKey(sessionId));
    if (!raw) return null;
    const question = JSON.parse(raw) as SessionQuestion;
    if (!question.questionId || !question.turnId || !question.questionText) return null;
    return question;
  } catch {
    return null;
  }
}
