import { StepFailedHandler } from './step-failed.handler';

function setup(markResult: { userId: string } | null = { userId: 'u1' }) {
  const realtime = { sendSessionTerminated: jest.fn() };
  const sessionCompletion = {
    markSystemFailed: jest.fn().mockResolvedValue(markResult),
  };
  const handler = new StepFailedHandler(
    realtime as any,
    sessionCompletion as any,
  );
  return { handler, realtime, sessionCompletion };
}

describe('StepFailedHandler', () => {
  it('skips events carrying neither sessionId nor workflowId', async () => {
    const { handler, realtime, sessionCompletion } = setup();
    await handler.handle({ step: 'x', phase: 'p', error: 'e' } as any);
    expect(sessionCompletion.markSystemFailed).not.toHaveBeenCalled();
    expect(realtime.sendSessionTerminated).not.toHaveBeenCalled();
  });

  it('does not notify anyone when the session is unknown', async () => {
    const { handler, realtime, sessionCompletion } = setup(null);
    await handler.handle({ sessionId: 'ghost', step: 'x' } as any);
    expect(sessionCompletion.markSystemFailed).toHaveBeenCalledWith('ghost', {
      step: 'x',
      phase: undefined,
      error: undefined,
    });
    expect(realtime.sendSessionTerminated).not.toHaveBeenCalled();
  });

  it("marks the session failed and sends sendSessionTerminated with reason 'system'", async () => {
    const { handler, realtime, sessionCompletion } = setup({ userId: 'u9' });
    await handler.handle({
      sessionId: 's1',
      step: 'evaluate',
      phase: 'final',
      error: 'timeout',
    } as any);
    expect(sessionCompletion.markSystemFailed).toHaveBeenCalledWith('s1', {
      step: 'evaluate',
      phase: 'final',
      error: 'timeout',
    });
    expect(realtime.sendSessionTerminated).toHaveBeenCalledWith('u9', {
      sessionId: 's1',
      reason: 'system',
    });
  });

  it('propagates a markSystemFailed rejection without notifying', async () => {
    const { handler, realtime, sessionCompletion } = setup();
    sessionCompletion.markSystemFailed.mockRejectedValue(new Error('db down'));
    await expect(handler.handle({ sessionId: 's1' } as any)).rejects.toThrow(
      'db down',
    );
    expect(realtime.sendSessionTerminated).not.toHaveBeenCalled();
  });
});
