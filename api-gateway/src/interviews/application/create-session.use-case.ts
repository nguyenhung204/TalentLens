import { Inject, Injectable, Logger, NotFoundException } from '@nestjs/common';
import {
  CvRepository,
  JobDescriptionRepository,
  SessionRepository,
  TransactionManager,
} from '../../database';
import { OutboxService } from '../../outbox';
import { CreateSessionDto } from '../dto/create-session.dto';
import { InterviewSession } from '../interfaces';
import {
  WORKFLOW_ENGINE,
  type WorkflowEngine,
} from './ports/workflow-engine.port';

/**
 * Create an interview session for a user.
 * Validates the JD (and CV when given), persists the session and writes the
 * session.created outbox event in one transaction, then starts the workflow
 * best-effort.
 */
@Injectable()
export class CreateSessionUseCase {
  private readonly logger = new Logger(CreateSessionUseCase.name);

  constructor(
    private readonly sessions: SessionRepository,
    private readonly jobDescriptions: JobDescriptionRepository,
    private readonly cvs: CvRepository,
    private readonly tx: TransactionManager,
    private readonly outbox: OutboxService,
    @Inject(WORKFLOW_ENGINE) private readonly workflow: WorkflowEngine,
  ) {}

  async execute(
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

      await this.outbox.publishEvent(client, {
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

    // The session is already durable, so a workflow failure is recoverable via
    // event replay or the /start endpoint — do not fail the request.
    try {
      await this.workflow.ensureStarted({
        sessionId: session.id,
        userId,
        jdId: dto.job_description_id,
        cvId: dto.cv_document_id ?? '',
        languagePreference: dto.language_preference,
        hasCv: !!dto.cv_document_id,
      });
    } catch (error) {
      this.logger.error(
        `Failed to initiate workflow for session ${session.id}: ${error instanceof Error ? error.message : String(error)}`,
      );
    }

    return session;
  }
}
