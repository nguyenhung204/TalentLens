import { HandleWorkflowEventUseCase } from './handle-workflow-event.use-case';

function setup() {
  const questionGenerated = { handle: jest.fn().mockResolvedValue(undefined) };
  const answerProcessed = { handle: jest.fn().mockResolvedValue(undefined) };
  const stepFailed = { handle: jest.fn().mockResolvedValue(undefined) };
  const useCase = new HandleWorkflowEventUseCase(
    questionGenerated as any,
    answerProcessed as any,
    stepFailed as any,
  );
  return { useCase, questionGenerated, answerProcessed, stepFailed };
}

describe('HandleWorkflowEventUseCase', () => {
  it('routes workflow.question_generated to the question handler only', async () => {
    const { useCase, questionGenerated, answerProcessed, stepFailed } = setup();
    const payload = { sessionId: 's1' };
    await useCase.execute('workflow.question_generated', payload);
    expect(questionGenerated.handle).toHaveBeenCalledWith(payload);
    expect(answerProcessed.handle).not.toHaveBeenCalled();
    expect(stepFailed.handle).not.toHaveBeenCalled();
  });

  it('routes workflow.answer_processed to the answer handler only', async () => {
    const { useCase, questionGenerated, answerProcessed, stepFailed } = setup();
    const payload = { sessionId: 's1' };
    await useCase.execute('workflow.answer_processed', payload);
    expect(answerProcessed.handle).toHaveBeenCalledWith(payload);
    expect(questionGenerated.handle).not.toHaveBeenCalled();
    expect(stepFailed.handle).not.toHaveBeenCalled();
  });

  it('routes workflow.step_failed to the step-failed handler only', async () => {
    const { useCase, questionGenerated, answerProcessed, stepFailed } = setup();
    const payload = { sessionId: 's1' };
    await useCase.execute('workflow.step_failed', payload);
    expect(stepFailed.handle).toHaveBeenCalledWith(payload);
    expect(questionGenerated.handle).not.toHaveBeenCalled();
    expect(answerProcessed.handle).not.toHaveBeenCalled();
  });

  it('consumes workflow.evaluation_completed without forwarding it to any handler', async () => {
    const { useCase, questionGenerated, answerProcessed, stepFailed } = setup();
    await expect(
      useCase.execute('workflow.evaluation_completed', {
        sessionId: 's1',
        questionId: 'q1',
      }),
    ).resolves.toBeUndefined();
    expect(questionGenerated.handle).not.toHaveBeenCalled();
    expect(answerProcessed.handle).not.toHaveBeenCalled();
    expect(stepFailed.handle).not.toHaveBeenCalled();
  });

  it('ignores an unexpected topic without calling any handler or throwing', async () => {
    const { useCase, questionGenerated, answerProcessed, stepFailed } = setup();
    await expect(
      useCase.execute('workflow.unknown', { sessionId: 's1' }),
    ).resolves.toBeUndefined();
    expect(questionGenerated.handle).not.toHaveBeenCalled();
    expect(answerProcessed.handle).not.toHaveBeenCalled();
    expect(stepFailed.handle).not.toHaveBeenCalled();
  });

  it('propagates a handler failure so the consumer can retry or dead-letter', async () => {
    const { useCase, stepFailed } = setup();
    stepFailed.handle.mockRejectedValue(new Error('boom'));
    await expect(
      useCase.execute('workflow.step_failed', { sessionId: 's1' }),
    ).rejects.toThrow('boom');
  });
});
