import { Inject, Injectable, NotFoundException, BadRequestException } from '@nestjs/common';
import { Pool } from 'pg';
import { PG_POOL } from '../interviews/pg.provider';
import { CreateConsentDto } from './dto';

@Injectable()
export class ConsentsService {
  constructor(@Inject(PG_POOL) private readonly pool: Pool) {}

  async create(userId: string, dto: CreateConsentDto) {
    if (!dto.mic || !dto.camera || !dto.screen || !dto.llm_processing) {
      throw new BadRequestException(
        'Mic, camera, screen recording, and AI processing consent are all required',
      );
    }
    const result = await this.pool.query(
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
    if (!result.rows[0])
      throw new NotFoundException('Interview session not found');
    return result.rows[0];
  }
}
