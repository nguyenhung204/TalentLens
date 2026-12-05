import type { Socket } from 'socket.io';
import type { PendingQuestion } from '../pending-question.store';
import type { SessionOwnership } from './session-ownership';
import type { RealtimeLogger } from './ports';

export type ResumeReplay = 'pending' | 'last_delivered' | 'none';
export type ResumeReadyAck = { acknowledged: boolean; replayed: ResumeReplay };

/** The same (session, turn) is re-asked at most once per window. */
export const RESUME_REPLAY_DEDUPE_MS = 5_000;

type PendingSource = {
  get(sessionId: string): Promise<PendingQuestion | null | undefined>;
  peek(sessionId: string): PendingQuestion | null | undefined;
  getLastDelivered(
    sessionId: string,
  ): Promise<PendingQuestion | null | undefined>;
};

/**
 * The room became active again after a pause (fullscreen / media / media gate
 * all passed), so audio may play and the listening window may open. Only now
 * does the gateway re-ask: replaying inside `session:resumed` made the TTS
 * start while the candidate was still in the share picker.
 *
 * `turnId` / `awaitingResponse` are client-declared and only ever affect that
 * client's own room (a wrong claim at worst suppresses its own re-ask).
 */
export class HandleResumeReady {
  private readonly recentReplays = new Map<string, number>();

  constructor(
    private readonly ownership: SessionOwnership,
    private readonly pending: PendingSource,
    private readonly isSuspended: (sessionId: string) => boolean,
    private readonly replayPending: (
      userId: string,
      sessionId: string,
      pending: PendingQuestion,
    ) => void,
    private readonly logger: RealtimeLogger,
    private readonly now: () => number = Date.now,
  ) {}

  async execute(
    client: Socket,
    data: {
      sessionId?: string;
      turnId?: string | null;
      awaitingResponse?: boolean;
    },
  ): Promise<ResumeReadyAck> {
    const none: ResumeReadyAck = { acknowledged: true, replayed: 'none' };
    const userId = client.data?.userId as string | undefined;
    const joined = client.data?.sessionId as string | undefined;
    const sessionId = data?.sessionId;
    // Not joined to this session: refuse (the client retries after rejoining).
    if (!userId || !sessionId || joined !== sessionId) {
      return { acknowledged: false, replayed: 'none' };
    }
    const session = await this.ownership.owned(sessionId, userId);
    if (session.status !== 'interviewing') return none;
    // Suspended (a pause the resume has not yet cleared): not acked, so the
    // client retries instead of believing the question was re-asked.
    if (this.isSuspended(sessionId)) {
      return { acknowledged: false, replayed: 'none' };
    }
    // Client-declared: a non-string turnId is malformed, never a crash.
    const rawTurnId: unknown = data.turnId;
    if (rawTurnId != null && typeof rawTurnId !== 'string') return none;
    const turnId = rawTurnId?.trim() || '';

    const pending = await this.pending.get(sessionId);
    if (pending) {
      return this.replayOnce(userId, sessionId, pending, 'pending');
    }
    if (data.awaitingResponse) return none;

    const delivered = await this.pending.getLastDelivered(sessionId);
    if (!delivered) return none;
    if (turnId && delivered.turnId !== turnId) return none;
    // A newer question may have been published while Redis answered.
    const newer = this.pending.peek(sessionId);
    if (newer) return this.replayOnce(userId, sessionId, newer, 'pending');
    return this.replayOnce(userId, sessionId, delivered, 'last_delivered');
  }

  /** A new pause begins: the next resume must be able to re-ask again. */
  forgetSession(sessionId: string): void {
    const prefix = `${sessionId}:`;
    for (const key of this.recentReplays.keys())
      if (key.startsWith(prefix)) this.recentReplays.delete(key);
  }

  private replayOnce(
    userId: string,
    sessionId: string,
    question: PendingQuestion,
    kind: Exclude<ResumeReplay, 'none'>,
  ): ResumeReadyAck {
    const key = `${sessionId}:${question.turnId}`;
    const at = this.now();
    const last = this.recentReplays.get(key);
    if (last !== undefined && at - last < RESUME_REPLAY_DEDUPE_MS) {
      return { acknowledged: true, replayed: 'none' };
    }
    this.pruneExpired(at);
    this.recentReplays.set(key, at);
    this.logger.log(
      `[turn] resume_ready replay session=${sessionId} turn=${question.turnId} kind=${kind}`,
    );
    this.replayPending(userId, sessionId, question);
    return { acknowledged: true, replayed: kind };
  }

  private pruneExpired(at: number): void {
    for (const [key, ts] of this.recentReplays)
      if (at - ts >= RESUME_REPLAY_DEDUPE_MS) this.recentReplays.delete(key);
  }
}
