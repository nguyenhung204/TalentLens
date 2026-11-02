import {
  Injectable,
  NotFoundException,
  BadRequestException,
} from '@nestjs/common';
import { ConsentRepository } from '../database';
import type { SessionConsentRow } from '../database/repositories/consent.repository';
import { CreateConsentDto } from './dto';

export type { SessionConsentRow };

@Injectable()
export class ConsentsService {
  constructor(private readonly consents: ConsentRepository) {}

  async create(
    userId: string,
    dto: CreateConsentDto,
  ): Promise<SessionConsentRow> {
    if (!dto.mic || !dto.camera || !dto.screen || !dto.llm_processing) {
      throw new BadRequestException(
        'Mic, camera, screen recording, and AI processing consent are all required',
      );
    }
    const row = await this.consents.upsertForOwnedSession({
      userId,
      sessionId: dto.session_id,
      mic: dto.mic,
      camera: dto.camera,
      screen: dto.screen,
      llmProcessing: dto.llm_processing,
      retentionDays: dto.retention_days,
    });
    if (!row) throw new NotFoundException('Interview session not found');
    return row;
  }

  /**
   * Read the consent record attached to a session. Visible to the candidate who
   * accepted it and to HR members of the campaign's organization — the HR report
   * has to prove what was consented to before showing any recording.
   */
  async getForSession(
    userId: string,
    sessionId: string,
  ): Promise<SessionConsentRow | null> {
    const row = await this.consents.findVisibleForSession(userId, sessionId);
    if (!row) {
      throw new NotFoundException('Interview session not found');
    }
    // The LEFT JOIN keeps authorization separate from existence: an authorized
    // caller on a session without consent gets null, not a 404.
    return row.session_id ? row : null;
  }
}
