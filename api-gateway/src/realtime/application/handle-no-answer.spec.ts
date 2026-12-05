import { AudioIngressService } from '../audio-ingress.service';
import { HandleNoAnswer, NoAnswerRegistry } from './handle-no-answer';

/**
 * Job 007 — no_answer use-case with a REAL AudioIngressService (so the
 * coalesce buffer is the production one) and mocked ownership / gRPC.
 */
function build(status = 'interviewing') {
  const ingress = new AudioIngressService({} as any, {} as any);
  const ownership = { owned: jest.fn().mockResolvedValue({ status }) };
  const grpc = { callSubmitAnswer: jest.fn().mockResolvedValue({}) };
  const pending = {
    peek: jest.fn().mockReturnValue({ turnId: 's1:T4' }),
    get: jest.fn().mockResolvedValue(null),
    getDelivered: jest.fn().mockResolvedValue(null),
  };
  const logger = { log: jest.fn(), warn: jest.fn(), error: jest.fn() };
  const registry = new NoAnswerRegistry();
  const useCase = new HandleNoAnswer(
    ownership as any,
    grpc as any,
    pending as any,
    ingress,
    registry,
    logger,
  );
  const client = {
    data: { userId: 'u1', sessionId: 's1' },
  } as any;
  /** The gateway coalesce buffer is keyed `sessionId:turnId`. */
  const coalesce = (turnId: string, text: string) =>
    (ingress as any).state.finalCoalesceBySession.set(`s1:${turnId}`, text);
  return { useCase, ingress, ownership, grpc, registry, client, coalesce };
}

const DATA = { questionId: 'q4', turnId: 's1:T4', questionIndex: 3 };

describe('HandleNoAnswer', () => {
  it('R-15 no_answer carries the coalesced short final as context', async () => {
    const t = build();
    t.coalesce('s1:T4', 'Hello, nghe tôi nói không?');

    await t.useCase.execute(t.client, DATA);

    expect(t.grpc.callSubmitAnswer).toHaveBeenCalledTimes(1);
    expect(t.grpc.callSubmitAnswer).toHaveBeenCalledWith(
      expect.objectContaining({
        answerText: '',
        conversationalContext: 'Hello, nghe tôi nói không?',
        contextSource: 'coalesced_final',
        contextConfidence: 0.8,
      }),
    );
  });

  it('R-15 keeps the stable partial as context when no short final is held', async () => {
    const t = build();
    jest
      .spyOn(t.ingress, 'getStableConversationalContext')
      .mockReturnValue({
        text: 'partial words',
        source: 'partial_fallback',
        confidence: 0.5,
        ageMs: 700,
      });

    await t.useCase.execute(t.client, DATA);

    expect(t.grpc.callSubmitAnswer).toHaveBeenCalledWith(
      expect.objectContaining({
        conversationalContext: 'partial words',
        contextSource: 'partial_fallback',
        contextConfidence: 0.5,
      }),
    );
  });

  it('R-15 drops the held-back final after sending it (never flushed later)', async () => {
    const t = build();
    t.coalesce('s1:T4', 'Hello, nghe tôi nói không?');

    await t.useCase.execute(t.client, DATA);

    expect(t.ingress.peekCoalescedFinal('s1', 's1:T4')).toBeUndefined();
  });

  it('R-14 (gateway leg) a silent turn is sent as no_answer with an empty context', async () => {
    const t = build();

    await t.useCase.execute(t.client, DATA);

    expect(t.grpc.callSubmitAnswer).toHaveBeenCalledWith(
      expect.objectContaining({ conversationalContext: '', contextSource: '' }),
    );
  });

  it('R-43 no_answer for a paused session is ignored and does not claim the turn', async () => {
    const t = build('paused');

    await t.useCase.execute(t.client, DATA);

    expect(t.grpc.callSubmitAnswer).not.toHaveBeenCalled();
    expect(t.registry.has('s1:s1:T4')).toBe(false);
  });

  it('R-43 the same no_answer is accepted once the session is interviewing again', async () => {
    const t = build('paused');
    await t.useCase.execute(t.client, DATA);
    t.ownership.owned.mockResolvedValue({ status: 'interviewing' });

    await t.useCase.execute(t.client, DATA);

    expect(t.grpc.callSubmitAnswer).toHaveBeenCalledTimes(1);
  });
});
