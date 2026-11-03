import { Injectable } from '@nestjs/common';
import { BaseRepository } from '../base.repository';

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

export interface ConsentFlagsRow {
  mic: boolean;
  camera: boolean;
  screen: boolean;
  llm_processing: boolean;
  accepted_at: Date;
}

/** Persistence boundary for the consents table. */
@Injectable()
export class ConsentRepository extends BaseRepository {
  /** Upsert a consent for a session owned by the user; null when not owned. */
  async upsertForOwnedSession(input: {
    userId: string;
    sessionId: string;
    mic: boolean;
    camera: boolean;
    screen: boolean;
    llmProcessing: boolean;
    retentionDays: number;
  }): Promise<SessionConsentRow | null> {
    return this.queryOne<SessionConsentRow>(
      `INSERT INTO consents (session_id, user_id, mic, camera, screen, llm_processing, retention_days)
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
        input.userId,
        input.sessionId,
        input.mic,
        input.camera,
        input.screen,
        input.llmProcessing,
        input.retentionDays,
      ],
    );
  }

  /**
   * Consent visible to the session's candidate or HR members of the campaign's
   * organization. Null row => session not visible; row with null session_id =>
   * visible session without consent.
   */
  async findVisibleForSession(
    userId: string,
    sessionId: string,
  ): Promise<SessionConsentRow | null> {
    return this.queryOne<SessionConsentRow>(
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
  }

  async findFlags(
    sessionId: string,
    userId: string,
  ): Promise<ConsentFlagsRow | null> {
    return this.queryOne<ConsentFlagsRow>(
      `SELECT mic, camera, screen, llm_processing, accepted_at
         FROM consents WHERE session_id = $1 AND user_id = $2`,
      [sessionId, userId],
    );
  }
}
