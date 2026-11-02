import { Inject, Injectable, Logger } from '@nestjs/common';
import { SessionRepository } from '../../database';
import { InterviewSession } from '../interfaces';
import {
  SESSION_REALTIME_NOTIFIER,
  type SessionRealtimeNotifier,
} from '../session-realtime.notifier';
import { planSessionClosing } from '../domain/session-closing';
import { isEndNoop } from '../domain/session-rules';
import {
  WORKFLOW_ENGINE,
  type WorkflowEngine,
} from './ports/workflow-engine.port';

/** Candidate ends the interview: play the closing line, then signal the workflow. */
@Injectable()
export class EndSessionUseCase {
  private readonly logger = new Logger(EndSessionUseCase.name);

  constructor(
    private readonly sessions: SessionRepository,
    @Inject(WORKFLOW_ENGINE) private readonly workflow: WorkflowEngine,
    @Inject(SESSION_REALTIME_NOTIFIER)
    private readonly notifier: SessionRealtimeNotifier,
  ) {}

  async execute(userId: string, sessionId: string): Promise<void> {
    const session = (await this.sessions.findByIdAndUserOrFail(
      sessionId,
      userId,
    )) as InterviewSession;
    if (isEndNoop(session.status)) return;

    const closing = planSessionClosing(session.language_preference);
    this.notifier.beginSessionConcluding(
      userId,
      sessionId,
      closing.text,
      closing.fallbackTtlMs,
      closing.language,
      `${sessionId}-closing`,
    );

    try {
      await this.workflow.signalCandidateEnd(sessionId);
    } catch (error) {
      this.logger.warn(
        `Failed to signal workflow end for session ${sessionId}: ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
    }
  }
}
