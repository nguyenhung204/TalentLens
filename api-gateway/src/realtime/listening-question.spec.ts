import {
  isNonAnswerListeningId,
  toMainListeningQuestionId,
} from './listening-question';

describe('listening-question helpers', () => {
  it('strips soft-turn suffixes to the main question id', () => {
    expect(toMainListeningQuestionId('hr-q-1-encourage-1')).toBe('hr-q-1');
    expect(toMainListeningQuestionId('abc-clarify-2')).toBe('abc');
    expect(toMainListeningQuestionId('uuid-redirect-3')).toBe('uuid');
    expect(toMainListeningQuestionId('hr-q-1-followup-1')).toBe('hr-q-1');
    expect(toMainListeningQuestionId('hr-q-1-confirm-1')).toBe('hr-q-1');
    expect(toMainListeningQuestionId('hr-q-2')).toBe('hr-q-2');
  });

  it('strips spoken repeat / hold / meta turns too', () => {
    expect(toMainListeningQuestionId('hr-q-1-repeat-2')).toBe('hr-q-1');
    expect(toMainListeningQuestionId('hr-q-1-hold-1')).toBe('hr-q-1');
    expect(toMainListeningQuestionId('hr-q-1-meta-1')).toBe('hr-q-1');
  });

  it('detects greeting/closing non-answer turns', () => {
    expect(isNonAnswerListeningId('greeting')).toBe(true);
    expect(isNonAnswerListeningId('sess-closing')).toBe(true);
    expect(isNonAnswerListeningId('hr-q-1-encourage-1')).toBe(false);
    expect(isNonAnswerListeningId('hr-q-1')).toBe(false);
  });
});
