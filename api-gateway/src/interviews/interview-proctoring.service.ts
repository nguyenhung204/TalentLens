import {
  Injectable,
  Logger,
  NotFoundException,
  BadRequestException,
  ForbiddenException,
  Inject,
} from '@nestjs/common';
import { InterviewLifecycleRepository, TransactionManager } from '../database';
import { InterruptSessionDto } from './dto/interrupt-session.dto';
import {
  InterviewSession,
  SessionCheckpoint,
  InterruptResult,
} from './interfaces';
import { GetInterviewCheckpointUseCase } from './application/get-interview-checkpoint.use-case';
import {
  SESSION_REALTIME_NOTIFIER,
  type SessionRealtimeNotifier,
} from './session-realtime.notifier';
import { GrpcClientService } from '../grpc-client/grpc-client.service';

/** Proctoring interrupt / resume flows with realtime side-effects. */
@Injectable()
export class InterviewProctoringService {
  private readonly logger = new Logger(InterviewProctoringService.name);

  constructor(
    private readonly tx: TransactionManager,
    private readonly lifecycle: InterviewLifecycleRepository,
    private readonly getCheckpoint: GetInterviewCheckpointUseCase,
    @Inject(SESSION_REALTIME_NOTIFIER)
    private readonly realtimeNotifier: SessionRealtimeNotifier,
    private readonly grpcClient: GrpcClientService,
  ) {}

  /**
   * Idempotent interrupt handler. The session is row-locked and all lifecycle
   * writes share one transaction; socket side-effects happen only after commit.
   */
  async interruptSession(
    userId: string,
    sessionId: string,
    dto: InterruptSessionDto,
  ): Promise<InterruptResult> {
    const outcome = await this.tx.execute(async (client) => {
      const session = await this.lifecycle.lockSessionForUser(
        client,
        sessionId,
        userId,
      );
      if (!session) throw new NotFoundException('Interview session not found');

      const maxAttempts = session.max_attempts ?? 3;
      let attemptCount = session.attempt_count ?? 0;

      if (
        [
          'completed',
          'forfeited',
          'awaiting_media',
          'evaluating',
          'system_failed',
        ].includes(session.status)
      ) {
        return { session: session as InterviewSession, notify: false };
      }

      // Check violation types: classify into terminal vs warning
      // Only tab_hidden and major breaches should consume terminal attempts.
      // screen_share_stopped and camera_stopped can be network/browser glitches - warn candidate first.
      const hasTerminalViolation = dto.reasons.some((r) =>
        ['tab_hidden', 'page_hide'].includes(r),
      );

      // Technical/warning-only violations (do not consume full attempt count immediately)
      const isWarningOnly = dto.reasons.every((r) =>
        [
          'fullscreen_exit',
          'camera_stopped',
          'looking_away',
          'face_not_detected',
          // No input for 3 minutes: the room disconnects, nobody misbehaved.
          'idle_timeout',
        ].includes(r),
      );

      if (session.status === 'paused') {
        // Record the extra reason but do not spend another attempt.
        await this.lifecycle.recordInterrupt(client, {
          sessionId,
          attemptNumber: attemptCount,
          questionIndex: dto.question_index,
          reasons: dto.reasons,
          clientMetadata: dto.client_metadata,
        });
        return {
          session: session as InterviewSession,
          notify: false,
          ensureTtsSuspended: true,
        };
      }

      // Only increment attempt count for terminal violation types (like tab_hidden)
      // or if it's explicitly not warning-only
      if (!isWarningOnly) {
        attemptCount += 1;
      }

      const reasonText = dto.reasons.join(', ');
      // Semantics: >= maxAttempts means reached or exceeded threshold (3rd violation triggers forfeit if max=3)
      const forfeited = hasTerminalViolation && attemptCount >= maxAttempts;
      const status = forfeited ? 'forfeited' : 'paused';
      const updated = await this.lifecycle.pauseForInterrupt(client, {
        sessionId,
        status,
        attemptCount,
        questionIndex: dto.question_index,
        reasonText,
      });
      await this.lifecycle.recordInterrupt(client, {
        sessionId,
        attemptNumber: attemptCount,
        questionIndex: dto.question_index,
        reasons: dto.reasons,
        clientMetadata: dto.client_metadata,
      });
      await this.lifecycle.recordTechnicalReasons(client, {
        sessionId,
        questionIndex: dto.question_index,
        reasons: dto.reasons,
        attemptCount,
      });
      return {
        session: updated as InterviewSession,
        notify: true,
        forfeited,
      };
    });

    // If session was forfeited, signal Temporal workflow to terminate
    if (outcome.forfeited) {
      await this.signalWorkflowForfeit(
        sessionId,
        outcome.session.attempt_count ?? 0,
        dto.reasons,
      );
    }

    if (outcome.ensureTtsSuspended) {
      // A failed audit transaction must never change the client state.
      this.realtimeNotifier.ensureTtsSuspended(sessionId);
    }
    if (!outcome.notify) return this.buildInterruptResult(outcome.session);

    const maxAttempts = outcome.session.max_attempts ?? 3;
    const attemptCount = outcome.session.attempt_count ?? 0;
    this.logger.log(
      `Interrupting session ${sessionId}: status=${outcome.session.status}, attempt=${attemptCount}/${maxAttempts}, reasons=${dto.reasons.join(', ')}`,
    );
    this.realtimeNotifier.sendSessionInterrupted(userId, {
      sessionId,
      status: outcome.session.status,
      attemptCount,
      maxAttempts,
      attemptsRemaining: Math.max(0, maxAttempts - attemptCount),
      forfeited: outcome.forfeited ?? false,
      reasons: dto.reasons,
      questionIndex: dto.question_index,
    });
    return this.buildInterruptResult(outcome.session, outcome.forfeited);
  }

  /** Resume from checkpoint after a violation, if attempts remain. */
  async resumeSession(
    userId: string,
    sessionId: string,
  ): Promise<SessionCheckpoint> {
    await this.tx.execute(async (client) => {
      const session = await this.lifecycle.lockSessionForUser(
        client,
        sessionId,
        userId,
      );
      if (!session) throw new NotFoundException('Interview session not found');

      const consent = await this.lifecycle.hasValidConsent(
        client,
        sessionId,
        userId,
      );
      if (!consent.valid) {
        throw new ForbiddenException(
          'Consent required before resuming interview',
        );
      }

      const maxAttempts = session.max_attempts ?? 3;
      const attemptCount = session.attempt_count ?? 0;
      if (session.status === 'forfeited') {
        throw new ForbiddenException(
          'Maximum violation attempts reached. Session forfeited.',
        );
      }
      if (attemptCount >= maxAttempts) {
        throw new ForbiddenException(
          'No attempts remaining. Session cannot be resumed.',
        );
      }
      // Idempotently accept an optimistic client-side pause from interviewing.
      if (session.status === 'paused') {
        await this.lifecycle.resumeIfPaused(client, sessionId);
      } else if (session.status !== 'interviewing') {
        throw new BadRequestException(
          `Cannot resume session with status ${session.status}`,
        );
      }
    });

    const checkpoint = await this.getCheckpoint.execute(userId, sessionId);
    this.realtimeNotifier.sendSessionResumed(userId, {
      sessionId,
      currentQuestionIndex: checkpoint.current_question_index,
      attemptsRemaining: checkpoint.attempts_remaining,
    });
    return checkpoint;
  }

  buildInterruptResult(
    session: InterviewSession,
    forfeited = session.status === 'forfeited',
  ): InterruptResult {
    const maxAttempts = session.max_attempts ?? 3;
    const attemptCount = session.attempt_count ?? 0;
    return {
      session_id: session.id,
      status: session.status,
      attempt_count: attemptCount,
      max_attempts: maxAttempts,
      attempts_remaining: Math.max(0, maxAttempts - attemptCount),
      current_question_index: session.current_question_index ?? 0,
      forfeited,
    };
  }

  /**
   * Signal Temporal workflow to terminate when session is forfeited.
   * Sends a command signal that the workflow listens for to gracefully exit.
   */
  private async signalWorkflowForfeit(
    sessionId: string,
    attemptCount: number,
    reasons: string[],
  ): Promise<void> {
    try {
      this.logger.log(
        `Signaling Temporal workflow to terminate forfeited session ${sessionId}: attempt=${attemptCount}, reasons=${reasons.join(', ')}`,
      );
      await this.grpcClient.callNotifySessionForfeited({
        sessionId,
        attemptCount,
        reasons,
      });
    } catch (error) {
      this.logger.error(
        `Failed to signal workflow forfeit for session ${sessionId}: ${error instanceof Error ? error.message : String(error)}`,
      );
      // Don't throw - the DB state is already forfeited, workflow will eventually timeout
    }
  }
}
