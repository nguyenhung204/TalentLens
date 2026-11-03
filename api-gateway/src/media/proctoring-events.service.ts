import {
  BadRequestException,
  HttpException,
  HttpStatus,
  Inject,
  Injectable,
  Logger,
} from '@nestjs/common';
import { Client as MinioClient } from 'minio';
import {
  MediaUploadRepository,
  ProctoringEventRepository,
  InterviewMediaRepository,
  TransactionManager,
} from '../database';
import type { ProctoringEventDbRow } from '../database/repositories/proctoring-event.repository';
import { MINIO_PRESIGN_CLIENT } from '../files/minio.provider';
import { ProctorEventDto, ProctorEventsBatchDto } from './dto';
import { MediaSessionAccess } from './media-session-access.service';
import {
  PROCTOR_EVENT_SEVERITY,
  ProctoringEventDto,
  ProctoringEventType,
  ProctoringSeverity,
} from './proctoring.types';

const BUCKET = 'interview-platform';
/** Evidence URLs are short-lived: HR opens them from a live report page. */
export const EVIDENCE_URL_EXPIRY_SECONDS = 300;
/** Rows written per session in a sliding 10 s window (≈ 3 full batches). */
export const MAX_PROCTOR_ROWS_PER_10S = 150;
/** Hard ceiling of distinct events per session; extra new ids are dropped. */
export const MAX_PROCTOR_EVENTS_PER_SESSION = 2000;
export const MAX_PROCTOR_META_BYTES = 2048;
const CAPTURE_FLAG_PATTERN = /^[a-z][a-z0-9_]{2,47}$/;
const MAX_READ_EVENTS = 5000;

interface NormalizedEvent {
  clientEventId: string;
  type: ProctoringEventType;
  severity: ProctoringSeverity;
  startedAtMs: number;
  endedAtMs: number | null;
  durationMs: number | null;
  occurredAt: string;
  questionIndex: number | null;
  evidenceObjectKey: string | null;
  meta: Record<string, unknown>;
}

export interface ProctorIngestResult {
  accepted: number;
  /** New events refused because the session reached its event ceiling. */
  dropped: number;
  captureFlags: string[];
}

type ProctoringEventRow = ProctoringEventDbRow;

/** Episodic proctoring evidence: browser ingest (P3) and HR read model (P4). */
@Injectable()
export class ProctoringEventsService {
  private readonly logger = new Logger(ProctoringEventsService.name);

  constructor(
    private readonly events: ProctoringEventRepository,
    private readonly mediaRepo: InterviewMediaRepository,
    private readonly uploads: MediaUploadRepository,
    private readonly tx: TransactionManager,
    private readonly access: MediaSessionAccess,
    @Inject(MINIO_PRESIGN_CLIENT)
    private readonly presignClient: MinioClient,
  ) {}

  async ingest(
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

  /** Events for HR review, ordered on the recording timeline. */
  async listForReview(sessionId: string): Promise<ProctoringEventDto[]> {
    const rows = await this.events
      .listForReview(sessionId, MAX_READ_EVENTS)
      .catch((error: unknown) => {
        this.logger.warn(
          `proctoring_events read failed for ${sessionId}: ${error instanceof Error ? error.message : String(error)}`,
        );
        return [] as ProctoringEventRow[];
      });
    return Promise.all(rows.map((row) => this.toDto(row)));
  }

  /** Session capture flags + recording epoch (defaults if not migrated). */
  async sessionCapture(
    sessionId: string,
  ): Promise<{ captureFlags: string[]; recordingStartedAt: string | null }> {
    const row = await this.mediaRepo.findCaptureState(sessionId);
    return {
      captureFlags: Array.isArray(row?.capture_flags) ? row.capture_flags : [],
      recordingStartedAt: toIso(row?.recording_started_at ?? null),
    };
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
        wellFormed.map((key) => `s3://${BUCKET}/${key}`),
      );
      verified = new Set(
        paths.map((path) => path.slice(`s3://${BUCKET}/`.length)),
      );
    }
    for (const event of claimed) {
      if (!verified.has(event.evidenceObjectKey as string)) {
        event.evidenceObjectKey = null;
        event.meta = { ...event.meta, evidence_status: 'rejected' };
      }
    }
  }

  private async toDto(row: ProctoringEventRow): Promise<ProctoringEventDto> {
    let evidenceUrl: string | null = null;
    if (row.evidence_object_key) {
      try {
        evidenceUrl = await this.presignClient.presignedGetObject(
          BUCKET,
          row.evidence_object_key,
          EVIDENCE_URL_EXPIRY_SECONDS,
        );
      } catch {
        evidenceUrl = null;
      }
    }
    return {
      id: row.id,
      source: row.source === 'server' ? 'server' : 'client',
      type: row.type as ProctoringEventType,
      severity: row.severity as ProctoringSeverity,
      startedAtMs: toIntOrNull(row.started_at_ms),
      endedAtMs: toIntOrNull(row.ended_at_ms),
      durationMs: toIntOrNull(row.duration_ms),
      occurredAt: toIso(row.occurred_at) ?? new Date(0).toISOString(),
      questionIndex: toIntOrNull(row.question_index),
      evidenceUrl,
      meta: row.meta && typeof row.meta === 'object' ? row.meta : {},
    };
  }
}

/** Same clientEventId twice in one batch: keep the latest, merge the end. */
function dedupeBatch(events: ProctorEventDto[]): ProctorEventDto[] {
  const byId = new Map<string, ProctorEventDto>();
  for (const event of events) {
    const prior = byId.get(event.clientEventId);
    byId.set(
      event.clientEventId,
      prior
        ? {
            ...prior,
            ...event,
            endedAtMs: event.endedAtMs ?? prior.endedAtMs,
            evidenceObjectKey:
              event.evidenceObjectKey ?? prior.evidenceObjectKey,
            meta: { ...(prior.meta ?? {}), ...(event.meta ?? {}) },
          }
        : event,
    );
  }
  return [...byId.values()];
}

export function normalizeEvent(event: ProctorEventDto): NormalizedEvent {
  const endedAtMs = event.endedAtMs ?? null;
  if (endedAtMs !== null && endedAtMs < event.startedAtMs) {
    throw new BadRequestException(
      `Event ${event.clientEventId}: endedAtMs is before startedAtMs`,
    );
  }
  const meta = event.meta ?? {};
  if (
    Buffer.byteLength(JSON.stringify(meta), 'utf8') > MAX_PROCTOR_META_BYTES
  ) {
    throw new BadRequestException(
      `Event ${event.clientEventId}: meta exceeds ${MAX_PROCTOR_META_BYTES} bytes`,
    );
  }
  if (event.type === 'capture_flag') {
    const flag = (meta as { flag?: unknown }).flag;
    if (typeof flag !== 'string' || !CAPTURE_FLAG_PATTERN.test(flag)) {
      throw new BadRequestException(
        `Event ${event.clientEventId}: capture_flag needs meta.flag (snake_case)`,
      );
    }
  }
  const key = event.evidenceObjectKey?.trim() || null;
  return {
    clientEventId: event.clientEventId,
    type: event.type,
    severity: PROCTOR_EVENT_SEVERITY[event.type],
    startedAtMs: event.startedAtMs,
    endedAtMs,
    durationMs: endedAtMs === null ? null : endedAtMs - event.startedAtMs,
    occurredAt: event.occurredAt,
    questionIndex: event.questionIndex ?? null,
    evidenceObjectKey: key,
    meta,
  };
}

function toIntOrNull(value: unknown): number | null {
  if (value === null || value === undefined) return null;
  const n = Number(value);
  return Number.isFinite(n) ? Math.trunc(n) : null;
}

function toIso(value: Date | string | null | undefined): string | null {
  if (!value) return null;
  const date = value instanceof Date ? value : new Date(value);
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
}
