import {
  buildQuestionPayload,
  buildSessionPayload,
  errorMessage,
  normalizeFit,
  resolveQuestionIndex,
} from './re-evaluation.mapper';
import type { EvaluationTurn } from './evaluation-input.builder';

describe('re-evaluation.mapper', () => {
  it('normalizes fit labels and rejects unknown ones', () => {
    expect(normalizeFit('Strong match')).toBe('strong_match');
    expect(normalizeFit('partial-match')).toBe('partial_match');
    expect(normalizeFit('great')).toBeNull();
    expect(normalizeFit(undefined)).toBeNull();
  });

  it('resolves question index by index first, then by id', () => {
    const turns = [
      { questionIndex: 2, questionId: 'q-b' },
    ] as unknown as EvaluationTurn[];
    expect(
      resolveQuestionIndex({ questionIndex: 2, questionId: 'x' }, turns),
    ).toBe(2);
    expect(
      resolveQuestionIndex({ questionIndex: 0, questionId: 'q-b' }, turns),
    ).toBe(2);
    expect(
      resolveQuestionIndex({ questionIndex: 9, questionId: 'zz' }, turns),
    ).toBeNull();
  });

  it('truncates error messages to 500 chars', () => {
    expect(errorMessage(new Error('x'.repeat(600)))).toHaveLength(500);
    expect(errorMessage('plain')).toBe('plain');
  });

  it('builds question and session payloads', () => {
    const q = buildQuestionPayload(
      {
        questionIndex: 1,
        questionId: 'a',
        score: 5,
        expectedAnswerFit: 'No match',
        semanticMatch: {
          matchedConcepts: ['a'],
          missingConcepts: [],
          hrNotes: '',
        },
      } as never,
      'run-1',
      't',
    );
    expect(q.fit).toBe('no_match');
    expect(q.feedback).toMatchObject({ re_evaluation_run_id: 'run-1' });
    const s = buildSessionPayload({ overallScore: 4 } as never, 'run-1', 't');
    expect(s.coverageJson).toBeNull();
    expect(JSON.parse(s.summaryJson)).toMatchObject({
      overallScore: 4,
      reEvaluationRunId: 'run-1',
    });
  });
});
