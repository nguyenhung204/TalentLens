import { Inject, Injectable, Logger } from '@nestjs/common';
import { Client as MinioClient } from 'minio';
import { ProctoringEventRepository } from '../../database';
import type { ProctoringEventDbRow } from '../../database/repositories/proctoring-event.repository';
import { MINIO_PRESIGN_CLIENT } from '../../files/minio.provider';
import {
  EVIDENCE_URL_EXPIRY_SECONDS,
  MAX_PROCTOR_READ_EVENTS,
  PROCTOR_EVIDENCE_BUCKET,
  toIntOrNull,
  toIso,
} from '../domain/proctoring-normalization';
import {
  ProctoringEventDto,
  ProctoringEventType,
  ProctoringSeverity,
} from '../proctoring.types';

/** HR read model (P4): events on the recording timeline + presigned evidence. */
@Injectable()
export class ListProctoringEventsForReviewUseCase {
  private readonly logger = new Logger(
    ListProctoringEventsForReviewUseCase.name,
  );

  constructor(
    private readonly events: ProctoringEventRepository,
    @Inject(MINIO_PRESIGN_CLIENT)
    private readonly presignClient: MinioClient,
  ) {}

  async execute(sessionId: string): Promise<ProctoringEventDto[]> {
    const rows = await this.events
      .listForReview(sessionId, MAX_PROCTOR_READ_EVENTS)
      .catch((error: unknown) => {
        this.logger.warn(
          `proctoring_events read failed for ${sessionId}: ${error instanceof Error ? error.message : String(error)}`,
        );
        return [] as ProctoringEventDbRow[];
      });
    return Promise.all(rows.map((row) => this.toDto(row)));
  }

  private async toDto(row: ProctoringEventDbRow): Promise<ProctoringEventDto> {
    let evidenceUrl: string | null = null;
    if (row.evidence_object_key) {
      try {
        evidenceUrl = await this.presignClient.presignedGetObject(
          PROCTOR_EVIDENCE_BUCKET,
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
