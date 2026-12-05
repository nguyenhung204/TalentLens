import { WsException } from '@nestjs/websockets';
import type { Socket } from 'socket.io';
import { toMainListeningQuestionId } from '../domain/listening-question';
import { isNoAnswerIgnoredStatus } from '../domain/session-status-policy';
import type { PendingQuestion } from '../pending-question.store';
import type { RealtimeLogger, WorkflowSignalPort } from './ports';
import type { SessionOwnership } from './session-ownership';

const COALESCED_FINAL_SOURCE = 'coalesced_final';
const COALESCED_FINAL_CONFIDENCE = 0.8;

/** Per-session dedupe of dismissed turns (`sessionId:turnId` claims). */
export class NoAnswerRegistry {
  private readonly claims = new Set<string>();

  has(key: string): boolean {
    return this.claims.has(key);
  }
  add(key: string): void {
    this.claims.add(key);
  }
  delete(key: string): void {
    this.claims.delete(key);
  }
  clearSession(sessionId: string): void {
    for (const key of this.claims)
      if (key.startsWith(`${sessionId}:`)) this.claims.delete(key);
  }
}

type PendingLookup = {
  peek(sessionId: string): PendingQuestion | undefined | null;
  get(sessionId: string): Promise<PendingQuestion | null | undefined>;
  getDelivered(
    sessionId: string,
    turnId: string,
  ): Promise<PendingQuestion | null | undefined>;
};

type AudioIngressNoAnswer = {
  /** Short final held back by the quality gate for this turn (not drained). */
  peekCoalescedFinal(sessionId: string, turnId: string): string | undefined;
  getStableConversationalContext(
    sessionId: string,
    turnId: string,
    allowFallback: boolean,
  ): { text: string; source: string; confidence: number } | null | undefined;
  discardUnacceptedFinals(sessionId: string, turnId: string): void;
};

export class HandleNoAnswer {
  constructor(
    private readonly ownership: SessionOwnership,
    private readonly grpc: WorkflowSignalPort,
    private readonly pending: PendingLookup,
    private readonly audioIngress: AudioIngressNoAnswer,
    private readonly registry: NoAnswerRegistry,
    private readonly logger: RealtimeLogger,
  ) {}

  async execute(
    client: Socket,
    data: { questionId?: string; turnId?: string; questionIndex?: number },
  ): Promise<void> {
    const userId = client.data?.userId as string | undefined;
    const sessionId = client.data?.sessionId as string | undefined;
    if (!userId) throw new WsException('Not authenticated');
    if (!sessionId)
      throw new WsException('Must join a session before signaling no_answer');
    if (!data?.questionId || !data?.turnId)
      throw new WsException('questionId and turnId required');
    const turnId = data.turnId.trim();
    const questionId = toMainListeningQuestionId(data.questionId);
    if (!turnId || !questionId)
      throw new WsException('questionId and turnId required');
    const noAnswerKey = `${sessionId}:${turnId}`;
    if (this.registry.has(noAnswerKey)) return;
    let session: { status: string };
    try {
      session = await this.ownership.owned(sessionId, userId);
    } catch (error) {
      if (error instanceof WsException) throw error;
      this.logger.warn(
        `no_answer session lookup failed session=${sessionId}: ${String(error)}`,
      );
      return;
    }
    if (isNoAnswerIgnoredStatus(session.status)) return;
    // Only a turn the workflow actually issued to this session may be
    // dismissed; arbitrary ids would grow the dedupe set without bound.
    if (!(await this.isIssuedTurn(sessionId, turnId))) {
      this.logger.warn(
        `Ignoring no_answer for unknown turn session=${sessionId} turn=${turnId}`,
      );
      return;
    }
    // Re-check after the awaits: a concurrent duplicate may have claimed it.
    if (this.registry.has(noAnswerKey)) return;
    this.registry.add(noAnswerKey);
    try {
      const stableContext = this.audioIngress.getStableConversationalContext(
        sessionId,
        turnId,
        true,
      );
      // A short final the quality gate held back is what the candidate really
      // said (e.g. "nhắc là câu hỏi"): it beats a provisional partial.
      const coalesced = this.audioIngress
        .peekCoalescedFinal(sessionId, turnId)
        ?.trim();
      const conversationalContext = coalesced
        ? {
            text: coalesced,
            source: COALESCED_FINAL_SOURCE,
            confidence: COALESCED_FINAL_CONFIDENCE,
          }
        : stableContext;
      this.audioIngress.discardUnacceptedFinals(sessionId, turnId);
      this.logger.log(
        `[turn] no_answer session=${sessionId} turn=${turnId} mainQuestion=${questionId} fallback=${Boolean(conversationalContext)} source=${conversationalContext?.source ?? 'none'} confidence=${conversationalContext?.confidence ?? 0}`,
      );
      await this.grpc.callSubmitAnswer({
        sessionId,
        questionId,
        turnId,
        answerText: '',
        answerAudioPath: '',
        answerDurationMs: 0,
        conversationalContext: conversationalContext?.text ?? '',
        contextSource: conversationalContext?.source ?? '',
        contextConfidence: conversationalContext?.confidence ?? 0,
        submissionId: `no-answer:${turnId}`,
      });
    } catch (error) {
      // Release the claim so the client's retry is not swallowed as a dupe.
      this.registry.delete(noAnswerKey);
      this.logger.warn(
        `Failed no_answer session=${sessionId}: ${String(error)}`,
      );
    }
  }

  /** The turn is the live pending one or was delivered to this session. */
  private async isIssuedTurn(
    sessionId: string,
    turnId: string,
  ): Promise<boolean> {
    if (this.pending.peek(sessionId)?.turnId === turnId) return true;
    try {
      if ((await this.pending.get(sessionId))?.turnId === turnId) return true;
      return Boolean(await this.pending.getDelivered(sessionId, turnId));
    } catch (error) {
      this.logger.warn(
        `Turn lookup failed session=${sessionId} turn=${turnId}: ${String(error)}`,
      );
      return false;
    }
  }
}
