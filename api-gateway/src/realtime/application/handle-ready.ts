import { WsException } from '@nestjs/websockets';
import type { Socket } from 'socket.io';
import type { AckResult, RealtimeLogger, WorkflowSignalPort } from './ports';
import type { SessionOwnership } from './session-ownership';

export class HandleReady {
  constructor(
    private readonly ownership: SessionOwnership,
    private readonly grpc: WorkflowSignalPort,
    private readonly cancelTts: (sessionId: string) => void,
    private readonly logger: RealtimeLogger,
  ) {}

  async execute(
    client: Socket,
    data: { sessionId?: string },
  ): Promise<AckResult> {
    const sessionId =
      (client.data?.sessionId as string | undefined) ?? data?.sessionId;
    if (!sessionId) throw new WsException('Session ID required');
    await this.ownership.assertOwner(client, sessionId);
    this.cancelTts(sessionId);
    try {
      await this.grpc.callNotifyCandidateEvent({
        sessionId,
        eventType: 'ready',
      });
      return { acknowledged: true };
    } catch (error) {
      this.logger.error(
        `Failed to notify ready ${sessionId}: ${String(error)}`,
      );
      return { acknowledged: false, error: 'workflow_unavailable' };
    }
  }
}
