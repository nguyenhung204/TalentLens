import { SessionCompletionService } from './session-completion.service';

describe('SessionCompletionService', () => {
  const event = {
    sessionId: 'session-001',
    summary: { overall: 'Good performance' },
    overall_score: 7.5,
    duration_seconds: 1800,
    scores: [
      {
        question_index: 0,
        question_text: 'Tell me about yourself',
        answer_text: 'I am a developer.',
        score: 8,
        feedback: { strengths: ['clear'] },
      },
    ],
  };

  function createService() {
    const tx = { execute: jest.fn(async (work) => work({ id: 'tx' })) };
    const sessions = {
      completeWithEvaluation: jest.fn(),
      markSystemFailed: jest.fn(),
    };
    const qa = { upsertCompletionEvaluation: jest.fn() };
    const lifecycle = {
      createCompletedEvaluationRun: jest.fn().mockResolvedValue(null),
      upsertEvaluationResult: jest.fn(),
      markCampaignCompleted: jest.fn(),
    };
    return {
      tx,
      sessions,
      qa,
      lifecycle,
      service: new SessionCompletionService(
        tx as any,
        sessions as any,
        qa as any,
        lifecycle as any,
      ),
    };
  }

  it('keeps the session, QA scores and campaign lifecycle in one transaction', async () => {
    const { service, tx, sessions, qa, lifecycle } = createService();

    await service.handleSessionCompleted(event);

    expect(tx.execute).toHaveBeenCalledTimes(1);
    expect(sessions.completeWithEvaluation).toHaveBeenCalledWith(
      { id: 'tx' },
      expect.objectContaining({
        sessionId: event.sessionId,
        overallScore: 7.5,
      }),
    );
    expect(qa.upsertCompletionEvaluation).toHaveBeenCalledWith(
      { id: 'tx' },
      expect.objectContaining({ questionIndex: 0, score: 8 }),
    );
    expect(lifecycle.markCampaignCompleted).toHaveBeenCalledWith(
      { id: 'tx' },
      event.sessionId,
    );
  });

  it('uses the durable completed evaluation run for coverage scores', async () => {
    const { service, lifecycle } = createService();
    lifecycle.createCompletedEvaluationRun.mockResolvedValue('run-1');
    const covered = {
      ...event,
      summary: { coverage: [{ concept: 'polymorphism' }] },
    };

    await service.handleSessionCompleted(covered);

    expect(lifecycle.createCompletedEvaluationRun).toHaveBeenCalled();
    expect(lifecycle.upsertEvaluationResult).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ runId: 'run-1', questionIndex: 0 }),
    );
  });
});
