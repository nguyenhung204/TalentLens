import type { PersistedAnswerSubmission } from './types';

function persistedSubmissionKey(sessionId: string): string {
  return `interview:answer-submission:${sessionId}`;
}

/** Read only durable metadata; answer text is never written to browser storage. */
export function readPersistedAnswerSubmission(
  sessionId: string,
): PersistedAnswerSubmission | null {
  if (typeof window === 'undefined') return null;
  try {
    const raw = window.sessionStorage.getItem(persistedSubmissionKey(sessionId));
    if (!raw) return null;
    const value = JSON.parse(raw) as PersistedAnswerSubmission;
    if (!value.submissionId || !value.questionId || !value.turnId) return null;
    return value;
  } catch {
    return null;
  }
}

export function persistAnswerSubmission(
  sessionId: string,
  value: PersistedAnswerSubmission,
): void {
  if (typeof window === 'undefined') return;
  try {
    window.sessionStorage.setItem(persistedSubmissionKey(sessionId), JSON.stringify(value));
  } catch {
    // The database remains the source of truth if storage is unavailable.
  }
}

export function removePersistedAnswerSubmission(sessionId: string): void {
  if (typeof window === 'undefined') return;
  try {
    window.sessionStorage.removeItem(persistedSubmissionKey(sessionId));
  } catch {
    // Ignore private-browsing/storage policy failures.
  }
}

export function createAnswerSubmissionId(): string {
  const randomUUID = globalThis.crypto?.randomUUID;
  if (typeof randomUUID === 'function') return randomUUID.call(globalThis.crypto);
  return `submission-${Date.now()}-${Math.random().toString(36).slice(2)}`;
}
