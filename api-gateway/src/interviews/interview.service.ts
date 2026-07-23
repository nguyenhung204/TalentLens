import {
  Injectable,
  Logger,
  NotFoundException,
  BadRequestException,
  ForbiddenException,
  ServiceUnavailableException,
  Inject,
  forwardRef,
} from '@nestjs/common';
import { Pool } from 'pg';
import { PG_POOL } from './pg.provider';
import { OutboxService } from '../outbox';
import { GrpcClientService } from '../grpc-client';
import { RealtimeGateway } from '../realtime/realtime.gateway';
import { CreateSessionDto } from './dto/create-session.dto';
import { SubmitAnswerDto } from './dto/submit-answer.dto';
import { InterruptSessionDto } from './dto/interrupt-session.dto';
import {
  InterviewSession,
  InterviewQA,
  SessionCompletedEvent,
  SessionCheckpoint,
  InterruptResult,
} from './interfaces';

@Injectable()
export class InterviewService {
  private readonly logger = new Logger(InterviewService.name);

  constructor(
    @Inject(PG_POOL) private readonly pool: Pool,
    private readonly outboxService: OutboxService,
    private readonly grpcClientService: GrpcClientService,
    @Inject(forwardRef(() => RealtimeGateway))
    private readonly realtimeGateway: RealtimeGateway,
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
    ];
    if (blockedStatuses.includes(session.status)) {
      throw new BadRequestException(
        `Cannot submit answers when session status is ${session.status}`,
      );
    }

    // Persist the answer to interview_qa table (UPSERT to avoid duplicates on resume)
    const result = await this.pool.query(
      `INSERT INTO interview_qa (session_id, question_index, question_text, answer_text, answer_audio_path)
       VALUES ($1, $2, $3, $4, $5)
       ON CONFLICT (session_id, question_index)
       DO UPDATE SET
         answer_text = EXCLUDED.answer_text,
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
      });
      this.logger.debug(
        `Answer submitted to Workflow Service for session ${dto.session_id}: acknowledged=${ack.acknowledged}, nextAction=${ack.nextAction}`,
      );
      // Positive heartbeat: the answer reached the workflow and the next turn
      // is being generated. Lets the client distinguish "thinking" from "dead".
      this.realtimeGateway.sendSessionProcessing(userId, dto.session_id);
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
   * Handle session.completed event from Workflow Service.
   * Persists transcript (scores per question), overall_score, summary, and updates session status.
   */
  async handleSessionCompleted(event: SessionCompletedEvent): Promise<void> {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');

      // Update interview session with completion data
      await client.query(
        `UPDATE interview_sessions
         SET status = 'completed',
             completed_at = NOW(),
             overall_score = $1,
             duration_seconds = $2,
             summary = $3
         WHERE id = $4`,
        [
          event.overall_score,
          event.duration_seconds,
          JSON.stringify(event.summary),
          event.sessionId,
        ],
      );

      // Persist/update scores and feedback for each question
      if (event.scores && event.scores.length > 0) {
        for (const scoreEntry of event.scores) {
          // Try to update existing QA entry; if not found, insert new one
          const updateResult = await client.query(
            `UPDATE interview_qa
             SET score = $1,
                 feedback = $2,
                 answer_text = COALESCE(NULLIF($5, ''), answer_text),
                 question_text = COALESCE(NULLIF($6, ''), question_text)
             WHERE session_id = $3 AND question_index = $4`,
            [
              scoreEntry.score,
              JSON.stringify(scoreEntry.feedback ?? {}),
              event.sessionId,
              scoreEntry.question_index,
              scoreEntry.answer_text ?? '',
              scoreEntry.question_text ?? '',
            ],
          );

          // If no existing row for this question_index, insert a new one
          if (updateResult.rowCount === 0) {
            await client.query(
              `INSERT INTO interview_qa (session_id, question_index, question_text, answer_text, score, feedback)
               VALUES ($1, $2, $3, $4, $5, $6)`,
              [
                event.sessionId,
                scoreEntry.question_index,
                scoreEntry.question_text,
                scoreEntry.answer_text,
                scoreEntry.score,
                JSON.stringify(scoreEntry.feedback ?? {}),
              ],
            );
          }
        }
      }

      // Keep HR invite and campaign-candidate lifecycle in sync.
      await client.query(
        `UPDATE invites SET status = 'COMPLETED'
         WHERE session_id = $1 AND status = 'IN_PROGRESS'`,
        [event.sessionId],
      );
      await client.query(
        `UPDATE campaign_candidates cc SET status = 'COMPLETED'
         FROM interview_sessions s
         WHERE s.id = $1
           AND cc.campaign_id = s.campaign_id
           AND cc.candidate_id = s.candidate_id`,
        [event.sessionId],
      );

      await client.query('COMMIT');
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  }

  /**
   * Retrieve a session by ID (for internal use or validation).
   */
  async getSession(sessionId: string): Promise<InterviewSession> {
    const result = await this.pool.query(
      'SELECT * FROM interview_sessions WHERE id = $1',
      [sessionId],
    );

    if (result.rows.length === 0) {
      throw new NotFoundException(
        `Interview session with id ${sessionId} not found`,
      );
    }

    return result.rows[0] as InterviewSession;
  }

  /**
   * Up to 5 tech hotwords from the session JD for Whisper initial_prompt.
   * Stable for the session — never inject full question text.
   */
  async getSttHotwordsForSession(sessionId: string): Promise<string[]> {
    const TECH = [
      'Docker',
      'Kubernetes',
      'K8s',
      'React',
      'Nodejs',
      'Node.js',
      'TypeScript',
      'JavaScript',
      'Python',
      'Java',
      'Golang',
      'CQRS',
      'GraphQL',
      'PostgreSQL',
      'MongoDB',
      'Redis',
      'AWS',
      'Azure',
      'GCP',
      'Kafka',
      'gRPC',
      'Spring',
      'Django',
      'FastAPI',
      'Next.js',
      'Vue',
      'Angular',
      'Terraform',
      'Linux',
      'Microservices',
    ];
    try {
      const session = await this.getSession(sessionId);
      const jdId = session.job_description_id;
      if (!jdId) return [];
      const jd = await this.pool.query(
        `SELECT description_text, competencies FROM job_descriptions WHERE id = $1`,
        [jdId],
      );
      if (!jd.rows[0]) return [];
      const row = jd.rows[0] as {
        description_text?: string | null;
        competencies?: unknown;
      };
      const parts: string[] = [row.description_text ?? ''];
      const comps = row.competencies;
      if (Array.isArray(comps)) {
        parts.push(...comps.map(String));
      } else if (comps && typeof comps === 'object') {
        const obj = comps as Record<string, unknown>;
        for (const key of ['skills', 'required_skills', 'competencies']) {
          const val = obj[key];
          if (Array.isArray(val)) parts.push(...val.map(String));
          else if (typeof val === 'string') parts.push(val);
        }
        parts.push(JSON.stringify(comps));
      }
      const blob = parts.join(' ');
      const found: string[] = [];
      const seen = new Set<string>();
      for (const candidate of TECH) {
        const re = new RegExp(
          `(?<![A-Za-z0-9])${candidate.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![A-Za-z0-9])`,
          'i',
        );
        if (!re.test(blob)) continue;
        const key = candidate.toLowerCase();
        if (seen.has(key)) continue;
        seen.add(key);
        const canonical = candidate
          .replace('Node.js', 'Nodejs')
          .replace('K8s', 'Kubernetes');
        if (seen.has(canonical.toLowerCase()) && canonical !== candidate) {
          continue;
        }
        found.push(canonical);
        if (found.length >= 12) break;
      }
      return found;
    } catch {
      return [];
    }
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
  async startInterview(userId: string, sessionId: string): Promise<InterviewSession> {
    const session = await this.assertSessionOwner(userId, sessionId);
    if (['forfeited', 'completed'].includes(session.status)) {
      throw new BadRequestException(`Session is ${session.status}`);
    }

    const result = await this.pool.query(
      `UPDATE interview_sessions
       SET status = 'interviewing',
           started_at = COALESCE(started_at, NOW())
       WHERE id = $1 AND user_id = $2
       RETURNING *`,
      [sessionId, userId],
    );
    const updated = result.rows[0] as InterviewSession;

    // Ensure the Temporal workflow exists before the client signals joined/ready.
    // Workflow init at session creation is best-effort and can be missed (gRPC
    // failure, session created before workflow-service was up, etc.).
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

      if (['completed', 'forfeited', 'awaiting_media', 'evaluating'].includes(status)) {
        await client.query('COMMIT');
        return this.buildInterruptResult(session);
      }

      if (status === 'paused') {
        // Already paused — log additional reasons without incrementing attempt,
        // but still cancel any in-flight TTS that may have started from a
        // late workflow event.
        this.audioStreamManager?.cancelTTS?.(sessionId);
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
      this.realtimeGateway.sendSessionInterrupted(userId, {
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
      if (session.status !== 'paused') {
        throw new BadRequestException(
          `Cannot resume session with status ${session.status}`,
        );
      }

      await client.query(
        `UPDATE interview_sessions
         SET status = 'interviewing', paused_at = NULL
         WHERE id = $1`,
        [sessionId],
      );

      await client.query('COMMIT');
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }

    const checkpoint = await this.getCheckpoint(userId, sessionId);
    this.realtimeGateway.sendSessionResumed(userId, {
      sessionId,
      currentQuestionIndex: checkpoint.current_question_index,
      attemptsRemaining: checkpoint.attempts_remaining,
    });
    return checkpoint;
  }

  /**
   * Transition to awaiting_media after interview ends (before evaluation).
   */
  async markAwaitingMedia(userId: string, sessionId: string): Promise<void> {
    await this.assertSessionOwner(userId, sessionId);
    await this.pool.query(
      `UPDATE interview_sessions SET status = 'awaiting_media' WHERE id = $1`,
      [sessionId],
    );
  }

  private buildInterruptResult(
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
