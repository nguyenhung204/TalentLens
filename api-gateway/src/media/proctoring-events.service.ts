import { Injectable } from '@nestjs/common';
import { GetSessionCaptureUseCase } from './application/get-session-capture.use-case';
import {
  IngestProctoringEventsUseCase,
  ProctorIngestResult,
} from './application/ingest-proctoring-events.use-case';
import { ListProctoringEventsForReviewUseCase } from './application/list-proctoring-events-for-review.use-case';
import { ProctorEventsBatchDto } from './dto';
import { ProctoringEventDto } from './proctoring.types';

export {
  EVIDENCE_URL_EXPIRY_SECONDS,
  MAX_PROCTOR_EVENTS_PER_SESSION,
  MAX_PROCTOR_META_BYTES,
  MAX_PROCTOR_ROWS_PER_10S,
} from './domain/proctoring-normalization';
export { normalizeEvent } from './application/normalize-event';
export type { ProctorIngestResult } from './application/ingest-proctoring-events.use-case';

/**
 * Episodic proctoring evidence: browser ingest (P3) and HR read model (P4).
 * Facade over the use-cases in `./application`; keeps the public surface
 * used by `MediaController` and `MediaService`.
 */
@Injectable()
export class ProctoringEventsService {
  constructor(
    private readonly ingestUseCase: IngestProctoringEventsUseCase,
    private readonly listForReviewUseCase: ListProctoringEventsForReviewUseCase,
    private readonly sessionCaptureUseCase: GetSessionCaptureUseCase,
  ) {}

  ingest(
    userId: string,
    sessionId: string,
    dto: ProctorEventsBatchDto,
  ): Promise<ProctorIngestResult> {
    return this.ingestUseCase.execute(userId, sessionId, dto);
  }

  /** Events for HR review, ordered on the recording timeline. */
  listForReview(sessionId: string): Promise<ProctoringEventDto[]> {
    return this.listForReviewUseCase.execute(sessionId);
  }

  /** Session capture flags + recording epoch (defaults if not migrated). */
  sessionCapture(
    sessionId: string,
  ): Promise<{ captureFlags: string[]; recordingStartedAt: string | null }> {
    return this.sessionCaptureUseCase.execute(sessionId);
  }
}
