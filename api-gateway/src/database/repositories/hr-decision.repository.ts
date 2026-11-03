import { Injectable } from '@nestjs/common';
import { PoolClient } from 'pg';
import { BaseRepository } from '../base.repository';

export interface HrDecisionRow {
  id: string;
  decision: string;
  note: string | null;
  decided_by: string | null;
  decided_at: Date;
}

export interface InsertHrDecisionInput {
  sessionId: string;
  decision: string;
  note: string | null;
  decidedBy: string;
}

/**
 * Persistence boundary for hr_decisions (append-only history).
 */
@Injectable()
export class HrDecisionRepository extends BaseRepository {
  /** Newest first; decided_by is the decider email. */
  async listForSession(
    sessionId: string,
    limit: number,
  ): Promise<HrDecisionRow[]> {
    const result = await this.query<HrDecisionRow>(
      `SELECT d.id, d.decision, d.note, u.email AS decided_by, d.decided_at
       FROM hr_decisions d
       LEFT JOIN users u ON u.id = d.decided_by
       WHERE d.session_id = $1
       ORDER BY d.decided_at DESC, d.id
       LIMIT $2`,
      [sessionId, limit],
    );
    return result.rows;
  }

  /** Returns the new row with `decided_by` NULL (caller fills the email). */
  async insert(
    client: PoolClient,
    input: InsertHrDecisionInput,
  ): Promise<HrDecisionRow> {
    const inserted = await this.queryWith<HrDecisionRow>(
      client,
      `INSERT INTO hr_decisions (session_id, decision, note, decided_by)
         VALUES ($1, $2, $3, $4)
         RETURNING id, decision, note, decided_at, NULL::text AS decided_by`,
      [input.sessionId, input.decision, input.note, input.decidedBy],
    );
    return inserted.rows[0];
  }
}
