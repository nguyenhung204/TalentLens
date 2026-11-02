import type { Socket } from 'socket.io';
import { isNonAnswerListeningId } from '../domain/listening-question';
import type { PendingQuestion } from '../pending-question.store';
import type { SessionOwnership } from './session-ownership';

export class HandlePlaybackFinished {
  constructor(
    private readonly ownership: SessionOwnership,
    private readonly pending: {
      peek(sessionId: string): PendingQuestion | undefined | null;
    },
    private readonly concluding: { isActive(sessionId: string): boolean },
    private readonly finalizeHandshake: (
      sessionId: string,
      playedQuestionId: string,
    ) => void,
    private readonly rotateListening: (
      sessionId: string,
      userId: string,
      questionId: string,
      languagePreference: string | undefined,
      sttHotwords: string[] | undefined,
      turnId: string,
    ) => void,
  ) {}

  async execute(
    client: Socket,
    data: { sessionId?: string; questionId?: string; turnId?: string },
  ): Promise<void> {
    const userId = client.data?.userId as string | undefined;
    const sessionId =
      (client.data?.sessionId as string | undefined) ?? data?.sessionId;
    if (!userId || !sessionId) return;
    try {
      await this.ownership.assertOwner(client, sessionId);
    } catch {
      return;
    }
    if (this.concluding.isActive(sessionId)) {
      // Mic is locked while concluding: never re-open listening here, only
      // complete the handshake when the closing turn itself finished playing.
      const playedQuestionId =
        typeof data?.questionId === 'string' ? data.questionId.trim() : '';
      this.finalizeHandshake(sessionId, playedQuestionId);
      return;
    }
    const pending = this.pending.peek(sessionId);
    const questionId = pending?.questionId || data?.questionId || '';
    const turnId = pending?.turnId || data?.turnId || '';
    if (!questionId || !turnId || isNonAnswerListeningId(questionId)) return;
    this.rotateListening(
      sessionId,
      userId,
      questionId,
      client.data?.languagePreference as string | undefined,
      client.data?.sttHotwords as string[] | undefined,
      turnId,
    );
  }
}
