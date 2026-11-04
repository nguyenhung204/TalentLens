import { Injectable } from '@nestjs/common';
import { InterviewMediaRepository } from '../../database';
import { toIso } from '../domain/proctoring-normalization';

export interface SessionCapture {
  captureFlags: string[];
  recordingStartedAt: string | null;
}

/** Session capture flags + recording epoch (defaults if not migrated). */
@Injectable()
export class GetSessionCaptureUseCase {
  constructor(private readonly mediaRepo: InterviewMediaRepository) {}

  async execute(sessionId: string): Promise<SessionCapture> {
    const row = await this.mediaRepo.findCaptureState(sessionId);
    return {
      captureFlags: Array.isArray(row?.capture_flags) ? row.capture_flags : [],
      recordingStartedAt: toIso(row?.recording_started_at ?? null),
    };
  }
}
