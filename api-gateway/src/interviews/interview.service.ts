import {
  Injectable,
  Logger,
  NotFoundException,
  BadRequestException,
  ConflictException,
  ForbiddenException,
  InternalServerErrorException,
  ServiceUnavailableException,
  Inject,
} from '@nestjs/common';
import { createHash } from 'crypto';
import {
  SessionRepository,
  InterviewQARepository,
  InterviewLifecycleRepository,
  JobDescriptionRepository,
  CvRepository,
  TransactionManager,
  AnswerSubmissionRepository,
} from '../database';
import { OutboxService } from '../outbox';
import { GrpcClientService } from '../grpc-client';
import { CreateSessionDto } from './dto/create-session.dto';
import { SubmitAnswerDto } from './dto/submit-answer.dto';
import {
  InterviewSession,
  InterviewQA,
  SessionCheckpoint,
  AnswerSubmissionRecovery,
} from './interfaces';
import { SessionQueryService } from './session-query.service';
import {
  SESSION_REALTIME_NOTIFIER,
  type SessionRealtimeNotifier,
} from './session-realtime.notifier';
import { AnswerSubmissionRelayWorker } from './answer-submission-relay.worker';
import { LiveSessionAdmission } from './live-session-admission';
import { SESSION_CLOSING_TEXT } from './closing-phrase';
import { MAX_INTERVIEW_QUESTIONS } from '../campaigns/dto';

@Injectable()
export class InterviewService {
  private readonly logger = new Logger(InterviewService.name);

  constructor(
    private readonly sessions: SessionRepository,
    private readonly qaRepo: InterviewQARepository,
    private readonly submissions: AnswerSubmissionRepository,
    private readonly lifecycle: InterviewLifecycleRepository,
    private readonly jobDescriptions: JobDescriptionRepository,
    private readonly cvs: CvRepository,
    private readonly tx: TransactionManager,
    private readonly outboxService: OutboxService,
    private readonly grpcClientService: GrpcClientService,
    private readonly sessionQuery: SessionQueryService,
    private readonly answerSubmissionRelay: AnswerSubmissionRelayWorker,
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
    const session = await this.tx.execute(async (client) => {
      if (
        !(await this.jobDescriptions.exists(dto.job_description_id, client))
      ) {
        throw new NotFoundException(
          `Job description with id ${dto.job_description_id} not found`,
        );
      }

      if (
        dto.cv_document_id &&
        !(await this.cvs.exists(dto.cv_document_id, client))
      ) {
        throw new NotFoundException(
          `CV document with id ${dto.cv_document_id} not found`,
        );
      }

      const created = await this.sessions.create(
        {
          userId,
          jobDescriptionId: dto.job_description_id,
          cvDocumentId: dto.cv_document_id ?? null,
          languagePreference: dto.language_preference,
        },
        client,
      );

      // Write session.created event to outbox
      await this.outboxService.publishEvent(client, {
        aggregateType: 'session',
        aggregateId: created.id,
        eventType: 'session.created',
        topic: 'session.created',
        payload: {
          sessionId: created.id,
          userId,
          jdId: dto.job_description_id,
          cvId: dto.cv_document_id ?? null,
          languagePreference: dto.language_preference,
          timestamp: new Date().toISOString(),
        },
      });

      return created as InterviewSession;
    });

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
  }

  /**
   * Submit an answer for a question in an active interview session.
   * Persists a durable submission relay row. Temporal's accepted receipt is
   * the only path that later promotes it into interview_qa.
   */
  async submitAnswer(
    userId: string,
    dto: SubmitAnswerDto,
  ): Promise<{ submission_id: string; status: 'pending' | 'accepted' }> {
    // Verify session belongs to user and is active
    const session = (await this.sessions.findByIdAndUserOrFail(
      dto.session_id,
      userId,
    )) as InterviewSession;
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

    const payloadHash = this.hashAnswerSubmission(dto);
    const persisted = await this.tx.execute(async (client) => {
      // Re-check under row lock so completion/pause cannot race a committed
      // answer submission into the durable relay after the outer read.
      const lockedSession = await this.sessions.lockForAnswerSubmission(
        client,
        dto.session_id,
        userId,
      );
      if (!lockedSession)
        throw new NotFoundException('Interview session not found');
      if (blockedStatuses.includes(lockedSession.status)) {
        throw new BadRequestException(
          `Cannot submit answers when session status is ${lockedSession.status}`,
        );
      }
      const claim = await this.submissions.createOrGet(client, {
        sessionId: dto.session_id,
        userId,
        submissionId: dto.submission_id,
        payloadHash,
        questionId: dto.question_id,
        turnId: dto.turn_id,
        questionIndex: dto.question_index,
        questionText: dto.question_text,
        answerText: dto.answer_text,
        answerAudioPath: dto.answer_audio_path ?? null,
        answerDurationMs: dto.answer_duration_ms ?? 0,
        answerStartMs: dto.answer_start_ms ?? null,
      });

      if (!claim.created) {
        if (claim.row.payload_hash !== payloadHash) {
          throw new ConflictException(
            'submission_id was already used with a different answer payload',
          );
        }
        return {
          created: false,
          qaId: claim.row.qa_id,
          qa: null as InterviewQA | null,
        };
      }

      // Do not mutate interview_qa here. Temporal is the authority for the
      // active turn; a stale submission must remain only a rejected relay row.
      // The Kafka receipt consumer promotes accepted rows atomically.
      return { created: true, qaId: null, qa: null as InterviewQA | null };
    });

    if (persisted.created) {
      // Start best-effort delivery immediately; the polling relay remains the
      // recovery path if this process dies before it can signal Temporal.
      this.answerSubmissionRelay.wake();
      this.realtimeNotifier.sendSessionProcessing(userId, dto.session_id);
    }
    return {
      submission_id: dto.submission_id,
      status: persisted.created ? 'pending' : 'accepted',
    };
  }

  private hashAnswerSubmission(dto: SubmitAnswerDto): string {
    return createHash('sha256')
      .update(
        JSON.stringify({
          questionId: dto.question_id,
          turnId: dto.turn_id,
          questionIndex: dto.question_index,
          questionText: dto.question_text,
          answerText: dto.answer_text,
          answerAudioPath: dto.answer_audio_path ?? '',
          answerDurationMs: dto.answer_duration_ms ?? 0,
          // Only when sent, so retries from older clients keep their hash.
          ...(dto.answer_start_ms != null
            ? { answerStartMs: dto.answer_start_ms }
            : {}),
        }),
      )
      .digest('hex');
  }

  /**
   * Retrieve a session by ID (for internal use or validation).
   */
  async getSession(sessionId: string): Promise<InterviewSession> {
    return this.sessionQuery.getSession(sessionId);
  }

  /**
   * WebSocket receipts are a low-latency notification only.  This endpoint is
   * the durable source of truth used after reload/reconnect, scoped to the
   * submission owner so a candidate cannot inspect another session's turn.
   */
  async getAnswerSubmission(
    userId: string,
    sessionId: string,
    submissionId: string,
  ): Promise<AnswerSubmissionRecovery> {
    const row = await this.submissions.findBySessionAndSubmissionForUser(
      sessionId,
      submissionId,
      userId,
    );
    if (!row) throw new NotFoundException('Answer submission not found');
    return {
      submission_id: row.submission_id,
      question_id: row.question_id,
      turn_id: row.turn_id,
      question_index: row.question_index,
      qa_id: row.qa_id,
      status: row.status,
      workflow_status: row.workflow_status,
      applied_action: row.applied_action,
      error_message: row.error_message,
      updated_at: row.updated_at,
    };
  }

  private async assertSessionOwner(
    userId: string,
    sessionId: string,
  ): Promise<InterviewSession> {
    return this.sessions.findByIdAndUserOrFail(
      sessionId,
      userId,
    ) as Promise<InterviewSession>;
  }

  /**
   * Mark session as actively interviewing (called when room starts).
   */
  private admission?: LiveSessionAdmission;

  private liveAdmission(): LiveSessionAdmission {
    this.admission ??= new LiveSessionAdmission(this.tx);
    return this.admission;
  }

  async startInterview(
    userId: string,
    sessionId: string,
  ): Promise<InterviewSession> {
    const session = await this.assertSessionOwner(userId, sessionId);

    const consent = await this.lifecycle.hasValidConsent(
      null,
      sessionId,
      userId,
    );
    if (!consent.valid) {
      throw new ForbiddenException(
        'Consent required before starting interview',
      );
    }

    // system_failed is retryable once AI/infra recovers — not a permanent end.
    let pendingStart: InterviewSession;
    if (session.status === 'interviewing') {
      // This state is written only after Temporal accepted the deterministic
      // workflow ID, so an idempotent retry can safely return immediately.
      return session;
    }

    if (session.status === 'starting') {
      // A competing /start already committed the request. Do not report it as
      // ready yet; independently ensure the same deterministic workflow and
      // confirm the shared state below.
      pendingStart = session;
    } else {
      if (!['created', 'system_failed'].includes(session.status)) {
        throw new BadRequestException(
          `Cannot start session in ${session.status}`,
        );
      }

      // LIVE_SESSION_CAPACITY > 0: count live seats + transition atomically
      // (throws 503 CAPACITY_FULL). Off: the original guarded transition.
      const admission = this.liveAdmission();
      const result = admission.enabled
        ? await admission.reserveStart(sessionId, userId)
        : await this.sessions.beginInterviewStart(sessionId, userId);
      if (result) {
        pendingStart = result as InterviewSession;
      } else {
        // A concurrent request may have won the guarded transition. It is not
        // workflow-ready merely because it is now starting.
        const latest = await this.assertSessionOwner(userId, sessionId);
        if (latest.status !== 'starting') {
          throw new BadRequestException(
            `Cannot start session in ${latest.status}`,
          );
        }
        pendingStart = latest;
      }
    }

    // Ensure the Temporal workflow exists before the client signals joined/ready.
    // Workflow init at session creation is best-effort and can be missed (gRPC
    // failure, session created before workflow-service was up, etc.).
    // Also restarts a completed/failed prior run after system_failed (reuse policy).
    try {
      await this.grpcClientService.callInitiateWorkflow({
        sessionId,
        userId,
        jdId: pendingStart.job_description_id,
        cvId: pendingStart.cv_document_id ?? '',
        languagePreference: pendingStart.language_preference ?? 'en',
        hasCv: !!pendingStart.cv_document_id,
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

    const confirmed = await this.sessions.confirmInterviewStarted(
      sessionId,
      userId,
    );
    if (confirmed) {
      return confirmed as InterviewSession;
    }

    // Another idempotent request confirmed first. Only `interviewing` is a
    // success; terminal transitions are never overwritten.
    const latest = await this.assertSessionOwner(userId, sessionId);
    if (latest.status !== 'interviewing') {
      throw new BadRequestException(`Cannot start session in ${latest.status}`);
    }
    return latest;
  }

  /**
   * Return checkpoint: completed QA, current question index, attempts remaining.
   */
  async getCheckpoint(
    userId: string,
    sessionId: string,
  ): Promise<SessionCheckpoint> {
    const session = await this.assertSessionOwner(userId, sessionId);

    const completedQa = await this.qaRepo.findAnsweredBySession(sessionId);

    const interruptEvents =
      await this.lifecycle.findRecentInterrupts(sessionId);

    const maxAttempts = session.max_attempts ?? 3;
    const attemptCount = session.attempt_count ?? 0;

    const consent = await this.lifecycle.hasValidConsent(
      null,
      sessionId,
      userId,
    );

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

  /**
   * Transition to awaiting_media after interview ends (before evaluation).
   */
  async markAwaitingMedia(userId: string, sessionId: string): Promise<void> {
    await this.assertSessionOwner(userId, sessionId);
    await this.sessions.markAwaitingMedia(sessionId);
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
    const closingText = SESSION_CLOSING_TEXT[language];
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
