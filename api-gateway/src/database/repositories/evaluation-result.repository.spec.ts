import { EvaluationResultRepository } from './evaluation-result.repository';
import { DatabaseService } from '../database.service';

describe('EvaluationResultRepository', () => {
  const repository = new EvaluationResultRepository({
    query: jest.fn(),
  } as unknown as DatabaseService);

  it('merges feedback instead of replacing it (keeps feedback.stt and friends)', async () => {
    const clientQuery = jest.fn().mockResolvedValue({ rows: [] });
    await repository.updateQuestionScore(
      { query: clientQuery } as unknown as Parameters<
        EvaluationResultRepository['updateQuestionScore']
      >[0],
      {
        sessionId: 's1',
        questionIndex: 1,
        score: 8,
        feedbackJson: '{}',
        answerSummary: 'sum',
        expectedAnswerFit: 'strong_match',
        semanticMatchJson: null,
      },
    );

    const [sql, values] = clientQuery.mock.calls[0] as [string, unknown[]];
    expect(sql).toContain("COALESCE(feedback, '{}'::jsonb) || $4::jsonb");
    expect(values.slice(0, 3)).toEqual(['s1', 1, 8]);
    expect(values[5]).toBe('strong_match');
  });
});
