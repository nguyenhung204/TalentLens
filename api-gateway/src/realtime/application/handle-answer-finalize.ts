import { WsException } from '@nestjs/websockets';
import type { Socket } from 'socket.io';
import type { SessionOwnership } from './session-ownership';

type AudioIngressFinalize = {
  activeTurnId(sessionId: string): string;
  /** Emits `transcript:final` for the turn's held-back short final, if any. */
  flushCoalescedTurn(
    sessionId: string,
    userId: string,
    turnId: string,
  ): boolean;
};

/**
 * "Finish answer": the candidate says they are done, so a short final the
 * quality gate was holding back for the active turn is released now (it would
 * otherwise only ever flush when the NEXT question arrives). The final is
 * emitted before this use-case resolves, hence before the socket.io ack, so
 * the client sees `transcript:final` before its `answer:finalize` ack.
 */
export class HandleAnswerFinalize {
  constructor(
    private readonly ownership: SessionOwnership,
    private readonly audioIngress: AudioIngressFinalize,
  ) {}

  async execute(
    client: Socket,
    data: { sessionId?: string; turnId?: string },
  ): Promise<{ flushed: boolean }> {
    const userId = client.data?.userId as string | undefined;
    const joined = client.data?.sessionId as string | undefined;
    if (!userId) throw new WsException('Not authenticated');
    if (!joined || !data?.sessionId || joined !== data.sessionId) {
      throw new WsException('Must join a session before finalizing an answer');
    }
    const rawTurnId: unknown = data.turnId;
    const turnId = typeof rawTurnId === 'string' ? rawTurnId.trim() : '';
    if (!turnId) throw new WsException('turnId required');
    const session = await this.ownership.owned(joined, userId);
    if (session.status !== 'interviewing') return { flushed: false };
    // Only the live listening turn may be flushed.
    if (this.audioIngress.activeTurnId(joined) !== turnId) {
      return { flushed: false };
    }
    return {
      flushed: this.audioIngress.flushCoalescedTurn(joined, userId, turnId),
    };
  }
}
