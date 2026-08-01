import { Injectable, NotFoundException, Inject } from '@nestjs/common';
import { Pool } from 'pg';
import { PG_POOL } from './pg.provider';
import { InterviewSession } from './interfaces';

/**
 * Read-only session lookups. Must not depend on InterviewService,
 * RealtimeGateway, or SESSION_REALTIME_NOTIFIER.
 */
@Injectable()
export class SessionQueryService {
  constructor(@Inject(PG_POOL) private readonly pool: Pool) {}

  async getSession(sessionId: string): Promise<InterviewSession> {
    const result = await this.pool.query(
      'SELECT * FROM interview_sessions WHERE id = $1',
      [sessionId],
    );

    if (result.rows.length === 0) {
      throw new NotFoundException(
        `Interview session with id ${sessionId} not found`,
      );
    }

    return result.rows[0] as InterviewSession;
  }
}
