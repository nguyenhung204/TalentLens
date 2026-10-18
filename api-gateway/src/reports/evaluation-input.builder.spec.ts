import * as fs from 'fs';
import * as path from 'path';
import {
  buildEvaluationTurnsFromRows,
  hasAnsweredTurn,
  resolveExpectedAnswer,
  type EvaluationQaRow,
  type EvaluationTurn,
} from './evaluation-input.builder';

interface GoldenFixture {
  expectedAnswers: Record<string, string>;
  rows: EvaluationQaRow[];
  expectedTurns: EvaluationTurn[];
}

// Shared with workflow-service evaluation_input_test.go: closeout and HR
// re-evaluation must turn the same interview_qa rows into the same request.
const GOLDEN = path.resolve(
  __dirname,
  '../../../workflow-service/internal/workflow/testdata/evaluation_input_golden.json',
);

function loadGolden(): GoldenFixture {
  return JSON.parse(fs.readFileSync(GOLDEN, 'utf8')) as GoldenFixture;
}

describe('buildEvaluationTurnsFromRows', () => {
  it('matches the closeout golden fixture exactly', () => {
    const fx = loadGolden();
    const expected = new Map(
      Object.entries(fx.expectedAnswers).map(([k, v]) => [Number(k), v]),
    );
    expect(buildEvaluationTurnsFromRows(fx.rows, expected)).toEqual(
      fx.expectedTurns,
    );
  });

  it('accepts feedback and concepts stored as JSON strings', () => {
    const turns = buildEvaluationTurnsFromRows(
      [
        {
          question_index: 2,
          question_text: 'Q',
          answer_text: 'A',
          expected_concepts: '["x"]',
          feedback: JSON.stringify({
            evaluation_input: { questionId: 'q-2', exchanges: [] },
          }),
          corrected: null,
        },
      ],
      new Map(),
    );
    expect(turns[0]).toMatchObject({
      questionId: 'q-2',
      expectedConcepts: ['x'],
      answerCorrected: false,
    });
  });

  it('treats a session with only unanswered rows as nothing to evaluate', () => {
    const turns = buildEvaluationTurnsFromRows(
      [
        {
          question_index: 1,
          question_text: 'Q',
          answer_text: '',
          expected_concepts: [],
          feedback: {},
          corrected: false,
        },
      ],
      new Map(),
    );
    expect(hasAnsweredTurn(turns)).toBe(false);
  });
});

describe('resolveExpectedAnswer', () => {
  const snapshot = [{ expected_answer: 'from invite' }];

  it('prefers the invite snapshot item for the question', () => {
    expect(resolveExpectedAnswer(1, snapshot, ['from campaign'])).toBe(
      'from invite',
    );
  });

  it('falls back to the campaign question at the same position', () => {
    expect(resolveExpectedAnswer(2, snapshot, ['c1', 'c2'])).toBe('c2');
    expect(resolveExpectedAnswer(1, [], ['c1'])).toBe('c1');
    expect(resolveExpectedAnswer(1, null, [])).toBe('');
  });

  it('never resolves an expected answer for the greeting (index 0)', () => {
    expect(resolveExpectedAnswer(0, snapshot, ['c1'])).toBe('');
  });
});
