import { Injectable } from '@nestjs/common';
import { InterviewMediaRepository, SessionRepository } from '../database';
import { InterviewSession } from './interfaces';

/**
 * Read-only session lookups. Must not depend on InterviewService,
 * RealtimeGateway, or SESSION_REALTIME_NOTIFIER.
 */
@Injectable()
export class SessionQueryService {
  constructor(
    private readonly sessions: SessionRepository,
    private readonly media: InterviewMediaRepository,
  ) {}

  async getSession(sessionId: string): Promise<InterviewSession> {
    return this.sessions.findByIdOrFail(sessionId) as Promise<InterviewSession>;
  }

  /**
   * Correct TTS adelay after the client reports when speech was actually audible.
   * Matches persist path pattern sessions/{sid}/tts/{qid}-*.wav
   */
  async updateTtsPlayhead(
    sessionId: string,
    questionId: string,
    startMs: number,
  ): Promise<number> {
    return this.media.updateTtsPlayhead(sessionId, questionId, startMs);
  }
}
