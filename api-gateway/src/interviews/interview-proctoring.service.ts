import {
  Injectable,
  Logger,
  NotFoundException,
  BadRequestException,
  ForbiddenException,
  Inject,
} from '@nestjs/common';
import { Pool } from 'pg';
import { PG_POOL } from './pg.provider';
import { InterruptSessionDto } from './dto/interrupt-session.dto';
import {
  InterviewSession,
  SessionCheckpoint,
  InterruptResult,
} from './interfaces';
import { InterviewService } from './interview.service';
import {
  SESSION_REALTIME_NOTIFIER,
  type SessionRealtimeNotifier,
} from './session-realtime.notifier';

/**
 * Proctoring interrupt / resume flows with realtime side-effects.
 */
@Injectable()
export class InterviewProctoringService {
  private readonly logger = new Logger(InterviewProctoringService.name);

  constructor(
    @Inject(PG_POOL) private readonly pool: Pool,
    private readonly interviewService: InterviewService,
    @Inject(SESSION_REALTIME_NOTIFIER)
    private readonly realtimeNotifier: SessionRealtimeNotifier,
  ) {}

  /**
   * Idempotent interrupt handler with row-level lock.
   * attempt_count increases once per interviewing→paused transition.
   */
  async interruptSession(
    userId: string,
    sessionId: string,
    dto: InterruptSessionDto,
  ): Promise<InterruptResult> {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');

      const lockResult = await client.query(
        `SELECT * FROM interview_sessions
         WHERE id = $1 AND user_id = $2
         FOR UPDATE`,
        [sessionId, userId],
      );
      if (!lockResult.rows[0]) {
        throw new NotFoundException('Interview session not found');
      }

      const session = lockResult.rows[0] as InterviewSession;
      const maxAttempts = session.max_attempts ?? 3;
      let attemptCount = session.attempt_count ?? 0;
      let status = session.status;
      let forfeited = false;

      if (
        [
          'completed',
          'forfeited',
          'awaiting_media',
          'evaluating',
          'system_failed',
        ].includes(status)
      ) {
        await client.query('COMMIT');
        return this.buildInterruptResult(session);
      }

      if (status === 'paused') {
        // Already paused — log additional reasons without incrementing attempt.
        // Re-assert TTS suspend in case a late workflow soft-turn started audio.
        this.realtimeNotifier.ensureTtsSuspended(sessionId);
        await client.query(
          `INSERT INTO session_interrupt_events
           (session_id, attempt_number, question_index, reasons, client_metadata)
           VALUES ($1, $2, $3, $4, $5)`,
          [
            sessionId,
            attemptCount,
            dto.question_index,
            dto.reasons,
            JSON.stringify(dto.client_metadata ?? {}),
          ],
        );
        await client.query('COMMIT');
        return this.buildInterruptResult(session);
      }

      // interviewing → paused (or created → paused)
      attemptCount += 1;
      const reasonText = dto.reasons.join(', ');
      forfeited = attemptCount >= maxAttempts;
      status = forfeited ? 'forfeited' : 'paused';

      await client.query(
        `UPDATE interview_sessions
         SET status = $1,
             attempt_count = $2,
             current_question_index = $3,
             paused_at = NOW(),
             last_interrupt_reason = $4
         WHERE id = $5`,
        [status, attemptCount, dto.question_index, reasonText, sessionId],
      );

      await client.query(
        `INSERT INTO session_interrupt_events
         (session_id, attempt_number, question_index, reasons, client_metadata)
         VALUES ($1, $2, $3, $4, $5)`,
        [
          sessionId,
          attemptCount,
          dto.question_index,
          dto.reasons,
          JSON.stringify(dto.client_metadata ?? {}),
        ],
      );

      // Log each reason as technical event for HR timeline
      for (const reason of dto.reasons) {
        await client.query(
          `INSERT INTO technical_media_events
           (session_id, question_index, event_type, value_json)
           VALUES ($1, $2, $3, $4)`,
          [
            sessionId,
            dto.question_index,
            reason,
            JSON.stringify({ attempt: attemptCount }),
          ],
        );
      }

      await client.query('COMMIT');

      const updated = {
        ...session,
        status,
        attempt_count: attemptCount,
        current_question_index: dto.question_index,
        last_interrupt_reason: reasonText,
      };

      // Notify client via WebSocket (also cancelTTS + latch TTS suspend)
      this.logger.log(
        `Interrupting session ${sessionId}: status=${status}, attempt=${attemptCount}/${maxAttempts}, reasons=${reasonText}`,
      );
      this.realtimeNotifier.sendSessionInterrupted(userId, {
        sessionId,
        status,
        attemptCount,
        maxAttempts,
        attemptsRemaining: Math.max(0, maxAttempts - attemptCount),
        forfeited,
        reasons: dto.reasons,
        questionIndex: dto.question_index,
      });

      return this.buildInterruptResult(updated, forfeited);
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  }

  /**
   * Resume from checkpoint after violation (if attempts remain).
   */
  async resumeSession(
    userId: string,
    sessionId: string,
  ): Promise<SessionCheckpoint> {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');

      const lockResult = await client.query(
        `SELECT * FROM interview_sessions
         WHERE id = $1 AND user_id = $2
         FOR UPDATE`,
        [sessionId, userId],
      );
      if (!lockResult.rows[0]) {
        throw new NotFoundException('Interview session not found');
      }

      const session = lockResult.rows[0] as InterviewSession;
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
      // Idempotent: client may have paused locally (optimistic fullscreen-exit)
      // without a successful server interrupt. Allow resume from interviewing so
      // TTS unsuspend + UI recovery still work instead of permanent 400.
      if (session.status === 'interviewing') {
        await client.query('COMMIT');
      } else if (session.status === 'paused') {
        await client.query(
          `UPDATE interview_sessions
           SET status = 'interviewing', paused_at = NULL
           WHERE id = $1`,
          [sessionId],
        );
        await client.query('COMMIT');
      } else {
        throw new BadRequestException(
          `Cannot resume session with status ${session.status}`,
        );
      }
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }

    const checkpoint = await this.interviewService.getCheckpoint(
      userId,
      sessionId,
    );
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
}
