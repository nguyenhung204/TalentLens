import { Injectable } from '@nestjs/common';
import { SessionRepository } from '../../database';

/** Transition to awaiting_media after the interview ends (before evaluation). */
@Injectable()
export class MarkAwaitingMediaUseCase {
  constructor(private readonly sessions: SessionRepository) {}

  async execute(userId: string, sessionId: string): Promise<void> {
    await this.sessions.findByIdAndUserOrFail(sessionId, userId);
    await this.sessions.markAwaitingMedia(sessionId);
  }
}
