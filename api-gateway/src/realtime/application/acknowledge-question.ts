import { WsException } from '@nestjs/websockets';
import type { Socket } from 'socket.io';
import type { SessionOwnership } from './session-ownership';

export class AcknowledgeQuestion {
  constructor(
    private readonly ownership: SessionOwnership,
    private readonly pending: {
      acknowledge(sessionId: string, turnId: string): Promise<unknown>;
    },
  ) {}

  async execute(
    client: Socket,
    turnId?: string,
  ): Promise<{ acknowledged: boolean }> {
    const sessionId = client.data?.sessionId as string | undefined;
    if (!sessionId || !turnId?.trim())
      throw new WsException('Session ID and turn ID required');
    await this.ownership.assertOwner(client, sessionId);
    await this.pending.acknowledge(sessionId, turnId.trim());
    return { acknowledged: true };
  }
}
