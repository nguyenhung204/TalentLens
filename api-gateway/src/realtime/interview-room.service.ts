import { Injectable } from '@nestjs/common';
import { WsException } from '@nestjs/websockets';
import { Socket } from 'socket.io';
import { SessionQueryService } from '../interviews/session-query.service';
import { SttHotwordsService } from '../interviews/stt-hotwords.service';

/** Session ownership checks and Socket.IO room hydration. */
@Injectable()
export class InterviewRoomService {
  constructor(
    private readonly sessions: SessionQueryService,
    private readonly hotwords: SttHotwordsService,
  ) {}

  async join(client: Socket, sessionId: string): Promise<any> {
    const userId = client.data?.userId as string | undefined;
    if (!userId) throw new WsException('Not authenticated');
    if (!sessionId) throw new WsException('Session ID required');
    const session = await this.getOwnedSession(sessionId, userId);
    client.data.sessionId = sessionId;
    client.join(`session:${sessionId}`);
    try {
      client.data.languagePreference = session.language_preference;
      client.data.sttHotwords =
        await this.hotwords.getSttHotwordsForSession(sessionId);
    } catch {
      client.data.languagePreference = undefined;
      client.data.sttHotwords = undefined;
    }
    return session;
  }

  async assertOwner(client: Socket, sessionId: string): Promise<void> {
    const userId = client.data?.userId as string | undefined;
    if (!userId) throw new WsException('Not authenticated');
    const joined = client.data?.sessionId as string | undefined;
    if (joined && joined !== sessionId) throw new WsException('Forbidden');
    await this.getOwnedSession(sessionId, userId);
  }

  async getOwnedSession(sessionId: string, userId: string): Promise<any> {
    try {
      const session = await this.sessions.getSession(sessionId);
      if (!session || session.user_id !== userId)
        throw new WsException('Forbidden');
      return session;
    } catch (error) {
      if (error instanceof WsException) throw error;
      throw new WsException('Session not found');
    }
  }
}
