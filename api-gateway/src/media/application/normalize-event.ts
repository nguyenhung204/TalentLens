import { BadRequestException } from '@nestjs/common';
import {
  CAPTURE_FLAG_PATTERN,
  MAX_PROCTOR_META_BYTES,
} from '../domain/proctoring-normalization';
import type { ProctorEventDto } from '../dto';
import {
  PROCTOR_EVENT_SEVERITY,
  ProctoringEventType,
  ProctoringSeverity,
} from '../proctoring.types';

export interface NormalizedEvent {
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

/**
 * Validates one client episode and stores the canonical severity.
 * Lives in `application/` (not `domain/`) because it answers with HTTP 400.
 */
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
