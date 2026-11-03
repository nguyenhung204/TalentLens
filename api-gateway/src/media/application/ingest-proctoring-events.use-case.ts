import { HttpException, HttpStatus, Injectable, Logger } from '@nestjs/common';
import {
  InterviewMediaRepository,
  MediaUploadRepository,
  ProctoringEventRepository,
  TransactionManager,
} from '../../database';
import {
  dedupeBatch,
  MAX_PROCTOR_EVENTS_PER_SESSION,
  MAX_PROCTOR_ROWS_PER_10S,
  PROCTOR_EVIDENCE_BUCKET,
} from '../domain/proctoring-normalization';
import { ProctorEventsBatchDto } from '../dto';
import { MediaSessionAccess } from '../media-session-access.service';
import { NormalizedEvent, normalizeEvent } from './normalize-event';

export interface ProctorIngestResult {
  accepted: number;
  /** New events refused because the session reached its event ceiling. */
  dropped: number;
  captureFlags: string[];
}

/**
 * Browser proctoring ingest (P3): access check, dedupe + normalize, 429 on
 * bursts, per-session ceiling, evidence verification, then one transaction
 * that records the epoch (first wins), upserts the episodes and merges the
 * capture flags. The order of these steps is a contract (see use-case spec).
 */
@Injectable()
export class IngestProctoringEventsUseCase {
  private readonly logger = new Logger(IngestProctoringEventsUseCase.name);

  constructor(
    private readonly events: ProctoringEventRepository,
    private readonly mediaRepo: InterviewMediaRepository,
    private readonly uploads: MediaUploadRepository,
    private readonly tx: TransactionManager,
    private readonly access: MediaSessionAccess,
  ) {}

  async execute(
    userId: string,
    sessionId: string,
    dto: ProctorEventsBatchDto,
  ): Promise<ProctorIngestResult> {
    await this.access.assertWriteAccess(userId, sessionId);
    const events = dedupeBatch(dto.events ?? []).map(normalizeEvent);

    const { recent, total } = await this.events.getSessionStats(sessionId);
    if (recent + events.length > MAX_PROCTOR_ROWS_PER_10S) {
      throw new HttpException(
        'Proctoring telemetry rate limit exceeded',
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }

    const { kept, dropped } = await this.applySessionCeiling(
      sessionId,
      events,
      total,
    );
    await this.attachVerifiedEvidence(sessionId, kept);
    const flags = kept
      .filter((event) => event.type === 'capture_flag')
      .map((event) => String(event.meta.flag));

    return this.tx.execute(async (client) => {
      if (dto.recordingStartedAt) {
        // First epoch wins: every startedAtMs is relative to it.
        await this.mediaRepo.setRecordingStartedAtIfUnset(
          client,
          sessionId,
          dto.recordingStartedAt,
        );
      }
      if (kept.length > 0) {
        await this.events.upsertClientEvents(client, sessionId, kept);
      }
      const captureFlags = await this.mediaRepo.mergeCaptureFlags(
        client,
        sessionId,
        flags,
      );
      return { accepted: kept.length, dropped, captureFlags };
    });
  }

  private async applySessionCeiling(
    sessionId: string,
    events: NormalizedEvent[],
    total: number,
  ): Promise<{ kept: NormalizedEvent[]; dropped: number }> {
    if (events.length === 0) return { kept: [], dropped: 0 };
    if (total + events.length <= MAX_PROCTOR_EVENTS_PER_SESSION) {
      return { kept: events, dropped: 0 };
    }
    const known = new Set(
      await this.events.findExistingClientEventIds(
        sessionId,
        events.map((event) => event.clientEventId),
      ),
    );
    let room = Math.max(0, MAX_PROCTOR_EVENTS_PER_SESSION - total);
    const kept: NormalizedEvent[] = [];
    let dropped = 0;
    for (const event of events) {
      if (known.has(event.clientEventId)) {
        kept.push(event); // episode update, not a new row
      } else if (room > 0) {
        room -= 1;
        kept.push(event);
      } else {
        dropped += 1;
      }
    }
    if (dropped > 0) {
      this.logger.warn(
        `Session ${sessionId} reached ${MAX_PROCTOR_EVENTS_PER_SESSION} proctoring events; dropped ${dropped}`,
      );
    }
    return { kept, dropped };
  }

  /**
   * Evidence must be a JPEG the candidate reserved and the server verified
   * for this session (`proctor_snapshot`). Anything else is detached rather
   * than failing the batch, so the client does not retry forever.
   */
  private async attachVerifiedEvidence(
    sessionId: string,
    events: NormalizedEvent[],
  ): Promise<void> {
    const prefix = `sessions/${sessionId}/proctor/`;
    const claimed = events.filter((event) => event.evidenceObjectKey);
    if (claimed.length === 0) return;
    const wellFormed = claimed
      .map((event) => event.evidenceObjectKey as string)
      .filter((key) => key.startsWith(prefix) && !key.includes('..'));
    let verified = new Set<string>();
    if (wellFormed.length > 0) {
      const paths = await this.uploads.findVerifiedSnapshotPaths(
        sessionId,
        wellFormed.map((key) => `s3://${PROCTOR_EVIDENCE_BUCKET}/${key}`),
      );
      verified = new Set(
        paths.map((path) =>
          path.slice(`s3://${PROCTOR_EVIDENCE_BUCKET}/`.length),
        ),
      );
    }
    for (const event of claimed) {
      if (!verified.has(event.evidenceObjectKey as string)) {
        event.evidenceObjectKey = null;
        event.meta = { ...event.meta, evidence_status: 'rejected' };
      }
    }
  }
}
