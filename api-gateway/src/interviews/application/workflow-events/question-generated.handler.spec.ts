import { QuestionGeneratedHandler } from './question-generated.handler';
import { resolveStepFailedSessionId } from '../../domain/workflow-events';

function setup(cache: string = 'new', suspended = false) {
  const realtime = {
    cacheSessionQuestion: jest.fn().mockResolvedValue(cache),
    isTtsSuspended: jest.fn().mockReturnValue(suspended),
    beginSessionConcluding: jest.fn(),
    sendSessionQuestion: jest.fn(),
    requestTTS: jest.fn(),
  };
  return { realtime, handler: new QuestionGeneratedHandler(realtime as any) };
}

const base = {
  sessionId: 's1',
  userId: 'u1',
  questionId: 'q1',
  turnId: 't1',
  questionText: 'Tell me about yourself',
};

describe('QuestionGeneratedHandler', () => {
  it('ignores events with missing required fields', async () => {
    const { handler, realtime } = setup();
    await handler.handle({ ...base, turnId: '' });
    expect(realtime.cacheSessionQuestion).not.toHaveBeenCalled();
  });

  it('caches, sends the question and requests TTS with the language voice', async () => {
    const { handler, realtime } = setup();
    await handler.handle({ ...base, languagePreference: 'vi' });
    expect(realtime.cacheSessionQuestion).toHaveBeenCalledWith(
      's1',
      expect.objectContaining({ voiceId: 'vi' }),
    );
    expect(realtime.sendSessionQuestion).toHaveBeenCalled();
    expect(realtime.requestTTS).toHaveBeenCalledWith(
      'u1',
      's1',
      base.questionText,
      'vi',
      'q1',
      't1',
    );
  });

  it('does not re-send a turn already delivered', async () => {
    const { handler, realtime } = setup('delivered');
    await handler.handle(base);
    expect(realtime.sendSessionQuestion).not.toHaveBeenCalled();
  });

  it('keeps the turn cached but pushes nothing while TTS is suspended', async () => {
    const { handler, realtime } = setup('new', true);
    await handler.handle(base);
    expect(realtime.cacheSessionQuestion).toHaveBeenCalled();
    expect(realtime.sendSessionQuestion).not.toHaveBeenCalled();
  });

  it('turns the closing topic into a session conclusion, not a question', async () => {
    const { handler, realtime } = setup();
    await handler.handle({ ...base, topic: 'closing', questionText: 'bye' });
    expect(realtime.beginSessionConcluding).toHaveBeenCalledWith(
      'u1',
      's1',
      'bye',
      2500 + 3000,
      'default',
      'q1',
    );
    expect(realtime.sendSessionQuestion).not.toHaveBeenCalled();
  });

  it('swallows a TTS failure', async () => {
    const { handler, realtime } = setup();
    realtime.requestTTS.mockImplementation(() => {
      throw new Error('tts down');
    });
    await expect(handler.handle(base)).resolves.toBeUndefined();
  });
});

describe('resolveStepFailedSessionId', () => {
  it('prefers sessionId, falls back to interview-{id} workflowId', () => {
    expect(resolveStepFailedSessionId({ sessionId: 'a' })).toBe('a');
    expect(resolveStepFailedSessionId({ workflowId: 'interview-xyz' })).toBe(
      'xyz',
    );
    expect(resolveStepFailedSessionId({ workflowId: 'other' })).toBeNull();
    expect(resolveStepFailedSessionId({})).toBeNull();
  });
});
