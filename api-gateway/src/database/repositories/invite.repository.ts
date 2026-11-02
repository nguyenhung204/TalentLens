import { Injectable } from '@nestjs/common';
import { PoolClient } from 'pg';
import { BaseRepository } from '../base.repository';

export interface InviteRow {
  id: string;
  campaign_id: string;
  candidate_id: string;
  token: string;
  status: string;
  expires_at: Date;
  session_id: string | null;
  [key: string]: unknown;
}

export interface InviteCampaignAccessRow {
  status: string;
  expires_at: Date | null;
}

export interface InviteQuestionSourceRow {
  question_text: string;
  expected_answer: string | null;
  language: string;
  source: string;
  sort_order: number | null;
  question_bank_item_id: string | null;
}

export interface InviteVerificationRow {
  status: string;
  expires_at: Date;
  title: string;
  screen_record_optional: boolean | null;
  language_preference: string | null;
  organization_name: string;
  email: string;
}

/** Invite joined with the campaign/candidate data needed to claim it. */
export interface InviteClaimRow extends InviteRow {
  title: string;
  job_description_id: string | null;
  language_preference: string;
  cv_document_id: string | null;
  email: string;
  user_id: string | null;
}

export type CampaignCandidateInviteStatus =
  | 'PENDING'
  | 'EXPIRED'
  | 'IN_PROGRESS'
  | 'REVOKED';

/**
 * Persistence boundary for invites and the campaign_candidates status that
 * mirrors the invite lifecycle.
 */
@Injectable()
export class InviteRepository extends BaseRepository {
  /** Campaign status/expiry, only if the user is a member of its organization. */
  async findCampaignForMember(
    campaignId: string,
    userId: string,
  ): Promise<InviteCampaignAccessRow | null> {
    return this.queryOne<InviteCampaignAccessRow>(
      `SELECT c.status, c.expires_at
       FROM campaigns c
       JOIN organization_members om ON om.org_id = c.organization_id
       WHERE c.id = $1 AND om.user_id = $2`,
      [campaignId, userId],
    );
  }

  /** Latest unexpired PENDING invite for the candidate, scoped to the member. */
  async findPendingForMember(
    campaignId: string,
    candidateId: string,
    userId: string,
  ): Promise<InviteRow | null> {
    return this.queryOne<InviteRow>(
      "SELECT i.* FROM invites i JOIN campaigns c ON c.id = i.campaign_id JOIN organization_members om ON om.org_id = c.organization_id WHERE i.campaign_id = $1 AND i.candidate_id = $2 AND om.user_id = $3 AND i.status = 'PENDING' AND i.expires_at > NOW() ORDER BY i.created_at DESC LIMIT 1",
      [campaignId, candidateId, userId],
    );
  }

  async listCampaignQuestions(
    campaignId: string,
  ): Promise<InviteQuestionSourceRow[]> {
    const result = await this.query<InviteQuestionSourceRow>(
      `SELECT question_text, expected_answer, language, source, sort_order,
              question_bank_item_id
       FROM campaign_questions
       WHERE campaign_id = $1
       ORDER BY sort_order ASC, created_at ASC`,
      [campaignId],
    );
    return result.rows;
  }

  /**
   * Insert the invite only if the candidate is on a published, unexpired
   * campaign of the member's organization (atomic access + expiry check).
   */
  async createIfPublishedForMember(input: {
    campaignId: string;
    candidateId: string;
    token: string;
    expiresAt: string;
    userId: string;
    questionsSnapshotJson: string;
  }): Promise<InviteRow | null> {
    return this.queryOne<InviteRow>(
      `INSERT INTO invites (campaign_id, candidate_id, token, expires_at, questions_snapshot)
       SELECT cc.campaign_id, cc.candidate_id, $3, $4, $6::jsonb
       FROM campaign_candidates cc
       JOIN campaigns c ON c.id = cc.campaign_id
       JOIN organization_members om ON om.org_id = c.organization_id
       WHERE cc.campaign_id = $1 AND cc.candidate_id = $2
         AND om.user_id = $5 AND c.status = 'published'
         AND (c.expires_at IS NULL OR c.expires_at > NOW())
       RETURNING *`,
      [
        input.campaignId,
        input.candidateId,
        input.token,
        input.expiresAt,
        input.userId,
        input.questionsSnapshotJson,
      ],
    );
  }

  async setCandidateStatus(
    campaignId: string,
    candidateId: string,
    status: CampaignCandidateInviteStatus,
    client?: PoolClient,
  ): Promise<void> {
    const sql = `UPDATE campaign_candidates SET status = '${status}'
       WHERE campaign_id = $1 AND candidate_id = $2`;
    const values = [campaignId, candidateId];
    if (client) {
      await this.queryWith(client, sql, values);
    } else {
      await this.query(sql, values);
    }
  }

  async findVerificationView(
    token: string,
  ): Promise<InviteVerificationRow | null> {
    return this.queryOne<InviteVerificationRow>(
      `SELECT i.status, i.expires_at, c.title, c.screen_record_optional,
              c.language_preference,
              o.name AS organization_name, candidate.email
       FROM invites i
       JOIN campaigns c ON c.id = i.campaign_id
       JOIN organizations o ON o.id = c.organization_id
       JOIN candidates candidate ON candidate.id = i.candidate_id
       WHERE i.token = $1`,
      [token],
    );
  }

  /** Flip a due PENDING/IN_PROGRESS invite to EXPIRED. */
  async expireByTokenIfDue(token: string): Promise<void> {
    await this.query(
      `UPDATE invites SET status = 'EXPIRED'
       WHERE token = $1 AND expires_at <= NOW()
         AND status IN ('PENDING', 'IN_PROGRESS')`,
      [token],
    );
  }

  /** Lock the invite, its candidate and campaign_candidate rows for claiming. */
  async lockForClaim(
    client: PoolClient,
    token: string,
  ): Promise<InviteClaimRow | null> {
    return this.queryOneWith<InviteClaimRow>(
      client,
      `SELECT i.*, c.title, c.job_description_id, c.language_preference,
                cc.cv_document_id, candidate.email, candidate.user_id
         FROM invites i
         JOIN campaigns c ON c.id = i.campaign_id
         JOIN candidates candidate ON candidate.id = i.candidate_id
         JOIN campaign_candidates cc
           ON cc.campaign_id = i.campaign_id AND cc.candidate_id = i.candidate_id
         WHERE i.token = $1 FOR UPDATE OF i, candidate, cc`,
      [token],
    );
  }

  async markExpired(client: PoolClient, inviteId: string): Promise<void> {
    await this.queryWith(
      client,
      `UPDATE invites SET status = 'EXPIRED' WHERE id = $1`,
      [inviteId],
    );
  }

  async linkCandidateToUser(
    client: PoolClient,
    candidateId: string,
    userId: string,
  ): Promise<void> {
    await this.queryWith(
      client,
      `UPDATE candidates SET user_id = $1 WHERE id = $2`,
      [userId, candidateId],
    );
  }

  async findSessionStatus(
    client: PoolClient,
    sessionId: string,
  ): Promise<string | null> {
    const row = await this.queryOneWith<{ status: string }>(
      client,
      `SELECT status FROM interview_sessions WHERE id = $1`,
      [sessionId],
    );
    return row?.status ?? null;
  }

  async createClaimSession(
    client: PoolClient,
    input: {
      userId: string;
      jobDescriptionId: string;
      cvDocumentId: string | null;
      languagePreference: string;
      campaignId: string;
      candidateId: string;
      inviteId: string;
    },
  ): Promise<string> {
    const result = await this.queryWith<{ id: string }>(
      client,
      `INSERT INTO interview_sessions
           (user_id, job_description_id, cv_document_id, language_preference,
            status, campaign_id, candidate_id, invite_id, started_at)
           VALUES ($1,$2,$3,$4,'created',$5,$6,$7,NOW()) RETURNING id`,
      [
        input.userId,
        input.jobDescriptionId,
        input.cvDocumentId,
        input.languagePreference,
        input.campaignId,
        input.candidateId,
        input.inviteId,
      ],
    );
    return result.rows[0].id;
  }

  async markInProgress(
    client: PoolClient,
    inviteId: string,
    sessionId: string,
  ): Promise<void> {
    await this.queryWith(
      client,
      `UPDATE invites SET status = 'IN_PROGRESS', session_id = $1,
         consumed_at = COALESCE(consumed_at, NOW()) WHERE id = $2`,
      [sessionId, inviteId],
    );
  }

  /** Revoke a PENDING/IN_PROGRESS invite on behalf of an org member. */
  async revokeActiveForMember(
    token: string,
    userId: string,
  ): Promise<InviteRow | null> {
    return this.queryOne<InviteRow>(
      `UPDATE invites i SET status = 'REVOKED'
       FROM campaigns c, organization_members om
       WHERE i.token = $1 AND c.id = i.campaign_id
         AND om.org_id = c.organization_id AND om.user_id = $2
         AND i.status IN ('PENDING', 'IN_PROGRESS')
       RETURNING i.*`,
      [token, userId],
    );
  }
}
