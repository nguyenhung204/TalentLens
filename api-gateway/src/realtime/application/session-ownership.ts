import { WsException } from '@nestjs/websockets';
import type { Socket } from 'socket.io';
import type { SessionLookupPort } from './ports';

/** Ownership checks shared by the room use-cases (same WsException messages as before). */
export class SessionOwnership {
  constructor(private readonly sessions: SessionLookupPort) {}

  async owned(sessionId: string, userId: string): Promise<any> {
    const session = await this.sessions.getSession(sessionId);
    if (!session || session.user_id !== userId)
      throw new WsException('Forbidden');
    return session;
  }

  async assertOwner(client: Socket, sessionId: string): Promise<void> {
    const userId = client.data?.userId as string | undefined;
    if (!userId) throw new WsException('Not authenticated');
    const joined = client.data?.sessionId as string | undefined;
    if (joined && joined !== sessionId) throw new WsException('Forbidden');
    await this.owned(sessionId, userId);
  }
}
