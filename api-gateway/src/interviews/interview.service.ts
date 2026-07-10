import {
  Injectable,
  Logger,
  NotFoundException,
  BadRequestException,
  Inject,
} from '@nestjs/common';
import { Pool } from 'pg';
import { PG_POOL } from './pg.provider';
import { OutboxService } from '../outbox';
import { GrpcClientService } from '../grpc-client';
import { CreateSessionDto } from './dto/create-session.dto';
import { SubmitAnswerDto } from './dto/submit-answer.dto';
import { InterviewSession, InterviewQA, SessionCompletedEvent } from './interfaces';

@Injectable()
export class InterviewService {
  private readonly logger = new Logger(InterviewService.name);

  constructor(
    @Inject(PG_POOL) private readonly pool: Pool,
    private readonly outboxService: OutboxService,
    private readonly grpcClientService: GrpcClientService,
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
        [userId, dto.job_description_id, dto.cv_document_id ?? null, dto.language_preference],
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
    if (session.status === 'completed') {
      throw new BadRequestException(
        'Cannot submit answers to a completed session',
      );
    }

    // Persist the answer to interview_qa table
    const result = await this.pool.query(
      `INSERT INTO interview_qa (session_id, question_index, question_text, answer_text, answer_audio_path)
       VALUES ($1, $2, $3, $4, $5)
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

    // Forward to Workflow Service via gRPC for evaluation orchestration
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
    } catch (error) {
      // Log the gRPC error but don't fail the request — the answer is persisted
      // and the Workflow Service can pick it up via event replay if needed
      this.logger.error(
        `Failed to forward answer to Workflow Service for session ${dto.session_id}: ${error instanceof Error ? error.message : String(error)}`,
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
             SET score = $1, feedback = $2
             WHERE session_id = $3 AND question_index = $4`,
            [
              scoreEntry.score,
              JSON.stringify(scoreEntry.feedback),
              event.sessionId,
              scoreEntry.question_index,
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
                JSON.stringify(scoreEntry.feedback),
              ],
            );
          }
        }
      }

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
}
