import {
  Inject,
  Injectable,
  NotFoundException,
  BadRequestException,
} from '@nestjs/common';
import { Pool } from 'pg';
import { PG_POOL } from '../interviews/pg.provider';
import { CreateConsentDto } from './dto';

/**
 * Consent row as stored. `session_id` comes back null when the LEFT JOIN found
 * no consent for an otherwise-visible session.
 */
export interface SessionConsentRow {
  session_id: string | null;
  user_id: string | null;
  mic: boolean;
  camera: boolean;
  screen: boolean;
  llm_processing: boolean;
  retention_days: number;
  accepted_at: Date;
}

@Injectable()
export class ConsentsService {
  constructor(@Inject(PG_POOL) private readonly pool: Pool) {}

  async create(
    userId: string,
    dto: CreateConsentDto,
  ): Promise<SessionConsentRow> {
    if (!dto.mic || !dto.camera || !dto.screen || !dto.llm_processing) {
      throw new BadRequestException(
        'Mic, camera, screen recording, and AI processing consent are all required',
      );
    }
    const result = await this.pool.query<SessionConsentRow>(
      `INSERT INTO consents
       (session_id, user_id, mic, camera, screen, llm_processing, retention_days)
       SELECT s.id, $1, $3, $4, $5, $6, $7
       FROM interview_sessions s WHERE s.id = $2 AND s.user_id = $1
       ON CONFLICT (session_id, user_id) DO UPDATE SET
         mic = EXCLUDED.mic,
         camera = EXCLUDED.camera,
         screen = EXCLUDED.screen,
         llm_processing = EXCLUDED.llm_processing,
         retention_days = EXCLUDED.retention_days,
         accepted_at = NOW()
       RETURNING *`,
      [
        userId,
        dto.session_id,
        dto.mic,
        dto.camera,
        dto.screen,
        dto.llm_processing,
        dto.retention_days,
      ],
    );
    const row = result.rows[0];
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
    const result = await this.pool.query<SessionConsentRow>(
      `SELECT c.session_id, c.user_id, c.mic, c.camera, c.screen,
              c.llm_processing, c.retention_days, c.accepted_at
       FROM interview_sessions s
       LEFT JOIN consents c ON c.session_id = s.id
       WHERE s.id = $1
         AND (
           s.user_id = $2
           OR EXISTS (
             SELECT 1 FROM campaigns cp
             JOIN organization_members om ON om.org_id = cp.organization_id
             WHERE cp.id = s.campaign_id AND om.user_id = $2
           )
         )`,
      [sessionId, userId],
    );
    const row = result.rows[0];
    if (!row) {
      throw new NotFoundException('Interview session not found');
    }
    // The LEFT JOIN keeps authorization separate from existence: an authorized
    // caller on a session without consent gets null, not a 404.
    return row.session_id ? row : null;
  }
}
