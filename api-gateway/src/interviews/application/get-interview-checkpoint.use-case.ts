import { Injectable } from '@nestjs/common';
import { requireOwnedSession } from './owned-session';
import {
  InterviewLifecycleRepository,
  InterviewQARepository,
  SessionRepository,
} from '../../database';
import { MAX_INTERVIEW_QUESTIONS } from '../../campaigns/dto';
import { SessionCheckpoint } from '../interfaces';

const DEFAULT_MAX_ATTEMPTS = 3;

/** Completed QA, current question index and attempts remaining for a session. */
@Injectable()
export class GetInterviewCheckpointUseCase {
  constructor(
    private readonly sessions: SessionRepository,
    private readonly qaRepo: InterviewQARepository,
    private readonly lifecycle: InterviewLifecycleRepository,
  ) {}

  async execute(userId: string, sessionId: string): Promise<SessionCheckpoint> {
    const session = await requireOwnedSession(this.sessions, sessionId, userId);

    const completedQa = await this.qaRepo.findAnsweredBySession(sessionId);
    const interruptEvents =
      await this.lifecycle.findRecentInterrupts(sessionId);
    const consent = await this.lifecycle.hasValidConsent(
      null,
      sessionId,
      userId,
    );

    const maxAttempts = session.max_attempts ?? DEFAULT_MAX_ATTEMPTS;
    const attemptCount = session.attempt_count ?? 0;

    return {
      session,
      completed_qa: completedQa,
      current_question_index: session.current_question_index ?? 0,
      total_questions: await this.sessions.countPrescribedQuestions(
        sessionId,
        MAX_INTERVIEW_QUESTIONS,
      ),
      attempts_remaining: Math.max(0, maxAttempts - attemptCount),
      interrupt_events: interruptEvents as {
        id: string;
        attempt_number: number;
        question_index: number;
        reasons: string[];
        created_at: Date;
      }[],
      consent: {
        has_consent: consent.valid,
        accepted_at: consent.acceptedAt,
      },
    };
  }
}
