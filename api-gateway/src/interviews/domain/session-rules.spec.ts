import { hashAnswerSubmission } from './answer-submission-hash';
import { planSessionClosing } from './session-closing';
import {
  canBeginStart,
  isAnswerSubmissionBlocked,
  isEndNoop,
} from './session-rules';

describe('session rules', () => {
  it('blocks answers once a session is no longer live', () => {
    expect(isAnswerSubmissionBlocked('paused')).toBe(true);
    expect(isAnswerSubmissionBlocked('interviewing')).toBe(false);
  });

  it('allows a fresh start only from created or system_failed', () => {
    expect(canBeginStart('created')).toBe(true);
    expect(canBeginStart('system_failed')).toBe(true);
    expect(canBeginStart('paused')).toBe(false);
  });

  it('treats terminal sessions as nothing left to end', () => {
    expect(isEndNoop('completed')).toBe(true);
    expect(isEndNoop('interviewing')).toBe(false);
  });
});

describe('hashAnswerSubmission', () => {
  const base = {
    question_id: 'q',
    turn_id: 't',
    question_index: 1,
    question_text: 'Q',
    answer_text: 'A',
  };

  it('is stable and payload-sensitive', () => {
    expect(hashAnswerSubmission(base)).toBe(hashAnswerSubmission({ ...base }));
    expect(hashAnswerSubmission(base)).not.toBe(
      hashAnswerSubmission({ ...base, answer_text: 'B' }),
    );
  });

  it('ignores an absent answer_start_ms so older clients keep their hash', () => {
    expect(hashAnswerSubmission(base)).toBe(
      hashAnswerSubmission({ ...base, answer_start_ms: null }),
    );
    expect(hashAnswerSubmission(base)).not.toBe(
      hashAnswerSubmission({ ...base, answer_start_ms: 0 }),
    );
  });
});

describe('planSessionClosing', () => {
  it('falls back to English and never goes below the TTS floor', () => {
    const plan = planSessionClosing(undefined);
    expect(plan.language).toBe('en');
    expect(plan.fallbackTtlMs).toBeGreaterThanOrEqual(2500 + 3000);
  });

  it('uses Vietnamese for vi', () => {
    expect(planSessionClosing('vi').language).toBe('vi');
  });
});
