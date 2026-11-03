import { WsException } from '@nestjs/websockets';
import type { Socket } from 'socket.io';
import type { PendingQuestion } from '../pending-question.store';
import {
  isFinishedStatus,
  isHeldStatus,
} from '../domain/session-status-policy';
import type { AckResult, SessionLookupPort, WorkflowSignalPort } from './ports';
import type { SessionOwnership } from './session-ownership';

export class HandleJoined {
  constructor(
    private readonly ownership: SessionOwnership,
    private readonly sessions: SessionLookupPort,
    private readonly grpc: WorkflowSignalPort,
    private readonly pending: {
      get(sessionId: string): Promise<PendingQuestion | null | undefined>;
    },
    private readonly replayPending: (
      userId: string,
      sessionId: string,
      pending: PendingQuestion,
    ) => void,
  ) {}

  async execute(
    client: Socket,
    data: { sessionId?: string },
  ): Promise<AckResult> {
    const userId = client.data?.userId as string | undefined;
    const sessionId = data?.sessionId ?? client.data?.sessionId;
    if (!userId) throw new WsException('Not authenticated');
    if (!sessionId) throw new WsException('Session ID required');
    const session = await this.ownership.owned(sessionId, userId);
    if (session.status === 'system_failed') {
      client.emit('session:terminated', { sessionId, reason: 'system' });
      return { acknowledged: false, error: 'system_failed' };
    }
    if (isFinishedStatus(session.status)) {
      client.emit('session:complete', { sessionId });
      return { acknowledged: false, error: 'session_complete' };
    }
    if (isHeldStatus(session.status)) {
      return { acknowledged: false, error: `session_${session.status}` };
    }
    try {
      await this.grpc.callNotifyCandidateEvent({
        sessionId,
        eventType: 'joined',
      });
    } catch (error) {
      return this.joinFailure(client, sessionId, error);
    }
    const pending = await this.pending.get(sessionId);
    if (pending) this.replayPending(userId, sessionId, pending);
    return { acknowledged: true };
  }

  private async joinFailure(
    client: Socket,
    sessionId: string,
    error: unknown,
  ): Promise<{ acknowledged: boolean; error: string }> {
    const message = error instanceof Error ? error.message : String(error);
    if (/already completed|not found/i.test(message)) {
      const latest = await this.sessions
        .getSession(sessionId)
        .catch(() => null);
      if (latest?.status === 'system_failed') {
        client.emit('session:terminated', { sessionId, reason: 'system' });
        return { acknowledged: false, error: 'system_failed' };
      }
      if (latest && isFinishedStatus(latest.status)) {
        client.emit('session:complete', { sessionId });
        return { acknowledged: false, error: 'session_complete' };
      }
      client.emit('session:terminated', { sessionId, reason: 'system' });
      return { acknowledged: false, error: 'workflow_not_found' };
    }
    client.emit('session:terminated', { sessionId, reason: 'system' });
    return { acknowledged: false, error: 'workflow_unavailable' };
  }
}
