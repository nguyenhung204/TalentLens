import { Injectable } from '@nestjs/common';
import { InterviewMediaRepository, SessionRepository } from '../database';
import { InterviewSession } from './interfaces';

/**
 * Read-only session lookups. Must not depend on the interview use-cases/InterviewController,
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
   * Matches the exact persist key sessions/{sid}/tts/{qid}-{seq}.wav and, when
   * known, the provisional start the clip row was inserted with.
   */
  async updateTtsPlayhead(
    sessionId: string,
    questionId: string,
    startMs: number,
    provisionalStartMs?: number | null,
  ): Promise<number> {
    return this.media.updateTtsPlayhead(
      sessionId,
      questionId,
      startMs,
      provisionalStartMs,
    );
  }
}
