import {
  BadRequestException,
  ForbiddenException,
  Inject,
  Injectable,
  Logger,
  ServiceUnavailableException,
} from '@nestjs/common';
import { requireOwnedSession } from './owned-session';
import {
  InterviewLifecycleRepository,
  LiveSessionRepository,
  SessionRepository,
  TransactionManager,
} from '../../database';
import { InterviewSession } from '../interfaces';
import { LiveSessionAdmission } from '../live-session-admission';
import { canBeginStart } from '../domain/session-rules';
import {
  WORKFLOW_ENGINE,
  type WorkflowEngine,
} from './ports/workflow-engine.port';

/**
 * Candidate enters the room. Idempotent: a retry on an already-interviewing or
 * already-starting session converges on the same workflow and final state.
 */
@Injectable()
export class StartInterviewUseCase {
  private readonly logger = new Logger(StartInterviewUseCase.name);
  private admission?: LiveSessionAdmission;

  constructor(
    private readonly sessions: SessionRepository,
    private readonly lifecycle: InterviewLifecycleRepository,
    private readonly tx: TransactionManager,
    private readonly liveSessions: LiveSessionRepository,
    @Inject(WORKFLOW_ENGINE) private readonly workflow: WorkflowEngine,
  ) {}

  async execute(userId: string, sessionId: string): Promise<InterviewSession> {
    const session = await this.findOwned(userId, sessionId);
    await this.assertConsent(userId, sessionId);

    // Written only after Temporal accepted the deterministic workflow ID, so an
    // idempotent retry can return immediately.
    if (session.status === 'interviewing') return session;

    const pending =
      session.status === 'starting'
        ? session
        : await this.beginStart(userId, session);

    await this.ensureWorkflow(sessionId, userId, pending);
    return this.confirmStarted(userId, sessionId);
  }

  private async assertConsent(
    userId: string,
    sessionId: string,
  ): Promise<void> {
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
  }

  /** Move created/system_failed → starting (capacity-guarded when enabled). */
  private async beginStart(
    userId: string,
    session: InterviewSession,
  ): Promise<InterviewSession> {
    if (!canBeginStart(session.status)) {
      throw new BadRequestException(
        `Cannot start session in ${session.status}`,
      );
    }

    const admission = this.liveAdmission();
    const result = admission.enabled
      ? await admission.reserveStart(session.id, userId)
      : await this.sessions.beginInterviewStart(session.id, userId);
    if (result) return result as InterviewSession;

    // A concurrent request won the guarded transition. `starting` is not
    // workflow-ready by itself, so continue and confirm below.
    const latest = await this.findOwned(userId, session.id);
    if (latest.status !== 'starting') {
      throw new BadRequestException(`Cannot start session in ${latest.status}`);
    }
    return latest;
  }

  /**
   * Workflow init at session creation is best-effort and can be missed, and a
   * system_failed session needs a fresh run, so (re)ensure it before the client
   * signals joined/ready.
   */
  private async ensureWorkflow(
    sessionId: string,
    userId: string,
    session: InterviewSession,
  ): Promise<void> {
    try {
      await this.workflow.ensureStarted({
        sessionId,
        userId,
        jdId: session.job_description_id,
        cvId: session.cv_document_id ?? '',
        languagePreference: session.language_preference ?? 'en',
        hasCv: !!session.cv_document_id,
      });
      this.logger.log(`Workflow ensured for session ${sessionId}`);
    } catch (error) {
      this.logger.error(
        `Failed to ensure workflow for session ${sessionId}: ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
      // Surface infra failure so the client does not enter a dead room.
      throw new ServiceUnavailableException(
        'Interview engine is temporarily unavailable. Please try again shortly.',
      );
    }
  }

  private async confirmStarted(
    userId: string,
    sessionId: string,
  ): Promise<InterviewSession> {
    const confirmed = await this.sessions.confirmInterviewStarted(
      sessionId,
      userId,
    );
    if (confirmed) return confirmed as InterviewSession;

    // Another idempotent request confirmed first. Only `interviewing` is a
    // success; terminal transitions are never overwritten.
    const latest = await this.findOwned(userId, sessionId);
    if (latest.status !== 'interviewing') {
      throw new BadRequestException(`Cannot start session in ${latest.status}`);
    }
    return latest;
  }

  private findOwned(
    userId: string,
    sessionId: string,
  ): Promise<InterviewSession> {
    return requireOwnedSession(this.sessions, sessionId, userId);
  }

  private liveAdmission(): LiveSessionAdmission {
    this.admission ??= new LiveSessionAdmission(this.tx, this.liveSessions);
    return this.admission;
  }
}
