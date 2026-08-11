import {
  Injectable,
  Logger,
  NotFoundException,
  BadRequestException,
  ServiceUnavailableException,
  Inject,
} from '@nestjs/common';
import { Pool } from 'pg';
import { PG_POOL } from './pg.provider';
import { OutboxService } from '../outbox';
import { GrpcClientService } from '../grpc-client';
import { CreateSessionDto } from './dto/create-session.dto';
import { SubmitAnswerDto } from './dto/submit-answer.dto';
import {
  InterviewSession,
  InterviewQA,
  SessionCheckpoint,
} from './interfaces';
import { SessionQueryService } from './session-query.service';
import {
  SESSION_REALTIME_NOTIFIER,
  type SessionRealtimeNotifier,
} from './session-realtime.notifier';

@Injectable()
export class InterviewService {
  private readonly logger = new Logger(InterviewService.name);

  constructor(
    @Inject(PG_POOL) private readonly pool: Pool,
    private readonly outboxService: OutboxService,
    private readonly grpcClientService: GrpcClientService,
    private readonly sessionQuery: SessionQueryService,
    @Inject(SESSION_REALTIME_NOTIFIER)
    private readonly realtimeNotifier: SessionRealtimeNotifier,
  ) {}

  /**
   * Create a new interview session.
   * Validates that the job_description_id exists.
   * Validates that cv_document_id exists if provided.
   * Writes session.created event to outbox within the same transaction.
   */
  async createSession(
    userId: string,
    dto: CreateSessionDto,
  ): Promise<InterviewSession> {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');

      // Validate job_description_id exists
      const jdResult = await client.query(
        'SELECT id FROM job_descriptions WHERE id = $1',
        [dto.job_description_id],
      );
      if (jdResult.rows.length === 0) {
        throw new NotFoundException(
          `Job description with id ${dto.job_description_id} not found`,
        );
      }

      // Validate cv_document_id exists if provided
      if (dto.cv_document_id) {
        const cvResult = await client.query(
          'SELECT id FROM cv_documents WHERE id = $1',
          [dto.cv_document_id],
        );
        if (cvResult.rows.length === 0) {
          throw new NotFoundException(
            `CV document with id ${dto.cv_document_id} not found`,
          );
        }
      }

      // Create interview session record
      const result = await client.query(
        `INSERT INTO interview_sessions (user_id, job_description_id, cv_document_id, language_preference, status)
         VALUES ($1, $2, $3, $4, 'created')
         RETURNING *`,
        [
          userId,
          dto.job_description_id,
          dto.cv_document_id ?? null,
          dto.language_preference,
        ],
      );

      const session = result.rows[0] as InterviewSession;

      // Write session.created event to outbox
      await this.outboxService.publishEvent(client, {
        aggregateType: 'session',
        aggregateId: session.id,
        eventType: 'session.created',
        topic: 'session.created',
        payload: {
          sessionId: session.id,
          userId,
          jdId: dto.job_description_id,
          cvId: dto.cv_document_id ?? null,
          languagePreference: dto.language_preference,
          timestamp: new Date().toISOString(),
        },
      });

      await client.query('COMMIT');

      // Initiate workflow in Workflow Service via gRPC
      try {
        await this.grpcClientService.callInitiateWorkflow({
          sessionId: session.id,
          userId,
          jdId: dto.job_description_id,
          cvId: dto.cv_document_id ?? '',
          languagePreference: dto.language_preference,
          hasCv: !!dto.cv_document_id,
        });
      } catch (error) {
        // Log the gRPC error but don't fail the request — the session is created
        // and the workflow can be initiated via event replay if needed
        this.logger.error(
          `Failed to initiate workflow for session ${session.id}: ${error instanceof Error ? error.message : String(error)}`,
        );
      }

      return session;
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  }

  /**
   * Submit an answer for a question in an active interview session.
   * Persists the answer to the interview_qa table and forwards to Workflow Service via gRPC.
   */
  async submitAnswer(
    userId: string,
    dto: SubmitAnswerDto,
  ): Promise<InterviewQA> {
    // Verify session belongs to user and is active
    const sessionResult = await this.pool.query(
      'SELECT * FROM interview_sessions WHERE id = $1 AND user_id = $2',
      [dto.session_id, userId],
    );

    if (sessionResult.rows.length === 0) {
      throw new NotFoundException(
        `Interview session with id ${dto.session_id} not found`,
      );
    }

    const session = sessionResult.rows[0] as InterviewSession;
    const blockedStatuses = [
      'completed',
      'forfeited',
      'paused',
      'awaiting_media',
      'evaluating',
      'system_failed',
    ];
    if (blockedStatuses.includes(session.status)) {
      throw new BadRequestException(
        `Cannot submit answers when session status is ${session.status}`,
      );
    }

    // Persist the answer to interview_qa (UPSERT). Soft-turn follow-ups on the
    // same question_index append so the HR report sees the full answer.
    const result = await this.pool.query(
      `INSERT INTO interview_qa (session_id, question_index, question_text, answer_text, answer_audio_path)
       VALUES ($1, $2, $3, $4, $5)
       ON CONFLICT (session_id, question_index)
       DO UPDATE SET
         answer_text = CASE
           WHEN NULLIF(BTRIM(interview_qa.answer_text), '') IS NULL
             THEN EXCLUDED.answer_text
           WHEN NULLIF(BTRIM(EXCLUDED.answer_text), '') IS NULL
             THEN interview_qa.answer_text
           WHEN interview_qa.answer_text = EXCLUDED.answer_text
             OR RIGHT(interview_qa.answer_text, LENGTH(EXCLUDED.answer_text) + 1)
                = E'\\n' || EXCLUDED.answer_text
             THEN interview_qa.answer_text
           ELSE interview_qa.answer_text || E'\\n' || EXCLUDED.answer_text
         END,
         question_text = EXCLUDED.question_text,
         answer_audio_path = COALESCE(EXCLUDED.answer_audio_path, interview_qa.answer_audio_path)
       RETURNING *`,
      [
        dto.session_id,
        dto.question_index,
        dto.question_text,
        dto.answer_text,
        dto.answer_audio_path ?? null,
      ],
    );

    const qa = result.rows[0] as InterviewQA;

    // Forward to Workflow Service via gRPC for evaluation orchestration.
    // callSubmitAnswer already retries transient gRPC errors with backoff.
    // The answer is persisted above, so if the workflow signal ultimately
    // fails we MUST surface it: previously the error was swallowed and the
    // client waited forever for a next question that never came ("AI freeze").
    try {
      const ack = await this.grpcClientService.callSubmitAnswer({
        sessionId: dto.session_id,
        questionId: qa.id,
        answerText: dto.answer_text,
        answerAudioPath: dto.answer_audio_path ?? '',
        answerDurationMs: dto.answer_duration_ms ?? 0,
      });
      this.logger.debug(
        `Answer submitted to Workflow Service for session ${dto.session_id}: acknowledged=${ack.acknowledged}, nextAction=${ack.nextAction}`,
      );
      // Positive heartbeat: the answer reached the workflow and the next turn
      // is being generated. Lets the client distinguish "thinking" from "dead".
      this.realtimeNotifier.sendSessionProcessing(userId, dto.session_id);
    } catch (error) {
      this.logger.error(
        `Failed to forward answer to Workflow Service for session ${dto.session_id}: ${error instanceof Error ? error.message : String(error)}`,
      );
      throw new ServiceUnavailableException(
        'Could not reach the interview workflow. Please try again.',
      );
    }

    return qa;
  }

  /**
   * Retrieve a session by ID (for internal use or validation).
   */
  async getSession(sessionId: string): Promise<InterviewSession> {
    return this.sessionQuery.getSession(sessionId);
  }

  private async assertSessionOwner(
    userId: string,
    sessionId: string,
  ): Promise<InterviewSession> {
    const result = await this.pool.query(
      'SELECT * FROM interview_sessions WHERE id = $1 AND user_id = $2',
      [sessionId, userId],
    );
    if (!result.rows[0]) {
      throw new NotFoundException('Interview session not found');
    }
    return result.rows[0] as InterviewSession;
  }

  /**
   * Mark session as actively interviewing (called when room starts).
   */
  async startInterview(
    userId: string,
    sessionId: string,
  ): Promise<InterviewSession> {
    const session = await this.assertSessionOwner(userId, sessionId);
    // system_failed is retryable once AI/infra recovers — not a permanent end.
    if (['forfeited', 'completed'].includes(session.status)) {
      throw new BadRequestException(`Session is ${session.status}`);
    }

    const result = await this.pool.query(
      `UPDATE interview_sessions
       SET status = 'interviewing',
           started_at = COALESCE(started_at, NOW()),
           completed_at = CASE
             WHEN status = 'system_failed' THEN NULL
             ELSE completed_at
           END,
           last_interrupt_reason = CASE
             WHEN status = 'system_failed' THEN NULL
             ELSE last_interrupt_reason
           END
       WHERE id = $1 AND user_id = $2
       RETURNING *`,
      [sessionId, userId],
    );
    const updated = result.rows[0] as InterviewSession;

    // Ensure the Temporal workflow exists before the client signals joined/ready.
    // Workflow init at session creation is best-effort and can be missed (gRPC
    // failure, session created before workflow-service was up, etc.).
    // Also restarts a completed/failed prior run after system_failed (reuse policy).
    try {
      await this.grpcClientService.callInitiateWorkflow({
        sessionId,
        userId,
        jdId: updated.job_description_id,
        cvId: updated.cv_document_id ?? '',
        languagePreference: updated.language_preference ?? 'en',
        hasCv: !!updated.cv_document_id,
      });
      this.logger.log(`Workflow ensured for session ${sessionId}`);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      // Already running is the normal case when init at creation succeeded.
      if (/already started|already exists|AlreadyStarted/i.test(message)) {
        this.logger.debug(`Workflow already running for session ${sessionId}`);
      } else {
        this.logger.error(
          `Failed to ensure workflow for session ${sessionId}: ${message}`,
        );
        // Surface infra failure so the client does not enter a dead room.
        throw new ServiceUnavailableException(
          'Interview engine is temporarily unavailable. Please try again shortly.',
        );
      }
    }

    return updated;
  }

  /**
   * Return checkpoint: completed QA, current question index, attempts remaining.
   */
  async getCheckpoint(
    userId: string,
    sessionId: string,
  ): Promise<SessionCheckpoint> {
    const session = await this.assertSessionOwner(userId, sessionId);

    const qaResult = await this.pool.query(
      `SELECT * FROM interview_qa
       WHERE session_id = $1 AND answer_text IS NOT NULL
       ORDER BY question_index ASC`,
      [sessionId],
    );

    const eventsResult = await this.pool.query(
      `SELECT id, attempt_number, question_index, reasons, created_at
       FROM session_interrupt_events
       WHERE session_id = $1
       ORDER BY created_at DESC
       LIMIT 20`,
      [sessionId],
    );

    const maxAttempts = session.max_attempts ?? 3;
    const attemptCount = session.attempt_count ?? 0;

    return {
      session,
      completed_qa: qaResult.rows as InterviewQA[],
      current_question_index: session.current_question_index ?? 0,
      attempts_remaining: Math.max(0, maxAttempts - attemptCount),
      interrupt_events: eventsResult.rows,
    };
  }

  /**
   * Transition to awaiting_media after interview ends (before evaluation).
   */
  async markAwaitingMedia(userId: string, sessionId: string): Promise<void> {
    await this.assertSessionOwner(userId, sessionId);
    await this.pool.query(
      `UPDATE interview_sessions
       SET status = 'awaiting_media'
       WHERE id = $1
         AND status NOT IN (
           'system_failed', 'forfeited', 'completed',
           'evaluating', 'evaluation_failed', 'media_failed'
         )`,
      [sessionId],
    );
  }

  async endSession(userId: string, sessionId: string): Promise<void> {
    const session = await this.assertSessionOwner(userId, sessionId);
    if (
      ['completed', 'forfeited', 'evaluating', 'system_failed'].includes(
        session.status,
      )
    ) {
      return;
    }

    const language = session.language_preference === 'vi' ? 'vi' : 'en';
    const closingText =
      language === 'vi'
        ? 'Cảm ơn bạn đã tham gia buổi phỏng vấn hôm nay. Chúng tôi sẽ tổng hợp kết quả và phản hồi sớm.'
        : 'Thank you for joining the interview today. We will review your responses and follow up soon.';
    const words = closingText.split(/\s+/).filter(Boolean).length;
    const estimatedTtsDurationMs = Math.max(2500, words * 420);
    const fallbackTtlMs = estimatedTtsDurationMs + 3000;

    this.realtimeNotifier.beginSessionConcluding(
      userId,
      sessionId,
      closingText,
      fallbackTtlMs,
      language,
      `${sessionId}-closing`,
    );

    try {
      await this.grpcClientService.callNotifyCandidateEvent({
        sessionId,
        eventType: 'end',
      });
    } catch (error) {
      this.logger.warn(
        `Failed to signal workflow end for session ${sessionId}: ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
    }
  }
}
