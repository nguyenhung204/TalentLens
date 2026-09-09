import { beforeEach, describe, expect, it } from 'vitest';
import {
  persistAnswerSubmission,
  readPersistedAnswerSubmission,
  removePersistedAnswerSubmission,
} from '@/hooks/interview-answer/submission-storage';

const sessionId = 'session-1';
const submission = {
  submissionId: 'submission-1',
  turnId: 'turn-1',
  questionId: 'question-1',
  questionIndex: 2,
  questionText: 'Describe a difficult project.',
  answerDurationMs: 12_500,
};

describe('answer submission storage', () => {
  beforeEach(() => {
    window.sessionStorage.clear();
  });

  it('round-trips durable metadata without storing answer text', () => {
    persistAnswerSubmission(sessionId, submission);

    expect(readPersistedAnswerSubmission(sessionId)).toEqual(submission);
    expect(window.sessionStorage.getItem(`interview:answer-submission:${sessionId}`)).not.toContain(
      'answerText',
    );
  });

  it('rejects malformed or incomplete browser storage', () => {
    window.sessionStorage.setItem(
      `interview:answer-submission:${sessionId}`,
      '{not-json',
    );
    expect(readPersistedAnswerSubmission(sessionId)).toBeNull();

    window.sessionStorage.setItem(
      `interview:answer-submission:${sessionId}`,
      JSON.stringify({ submissionId: 'submission-1' }),
    );
    expect(readPersistedAnswerSubmission(sessionId)).toBeNull();
  });

  it('removes the durable submission after the next question arrives', () => {
    persistAnswerSubmission(sessionId, submission);
    removePersistedAnswerSubmission(sessionId);

    expect(readPersistedAnswerSubmission(sessionId)).toBeNull();
  });
});
