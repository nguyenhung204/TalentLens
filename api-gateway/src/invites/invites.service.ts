import {
  BadRequestException,
  ForbiddenException,
  GoneException,
  Injectable,
  Logger,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import * as crypto from 'crypto';
import { JwtService } from '../auth/jwt.service';
import type { JwtPayload } from '../auth/interfaces/jwt-payload.interface';
import { GrpcClientService } from '../grpc-client';
import { DatabaseService } from '../database';
import { OutboxService } from '../outbox';
import { GenerateInviteDto } from './dto';
import { assertCampaignNotExpired } from '../campaigns/campaign-expiration';

export const SCOPED_SESSION_TTL_SECONDS = 2 * 60 * 60; // 2 hours

@Injectable()
export class InvitesService {
  private readonly logger = new Logger(InvitesService.name);

  constructor(
    private readonly db: DatabaseService,
    private readonly jwtService: JwtService,
    private readonly outbox: OutboxService,
    private readonly grpcClientService: GrpcClientService,
  ) {}

  async generate(userId: string, dto: GenerateInviteDto) {
    const campaignResult = await this.db.query(
      `SELECT c.status, c.expires_at
       FROM campaigns c
       JOIN organization_members om ON om.org_id = c.organization_id
       WHERE c.id = $1 AND om.user_id = $2`,
      [dto.campaign_id, userId],
    );
    const campaign = campaignResult.rows[0];
    if (!campaign) {
      throw new NotFoundException('Campaign not found or access denied');
    }
    if (campaign.status !== 'published') {
      throw new BadRequestException(
        'Campaign must be published before generating invites',
      );
    }
    assertCampaignNotExpired(campaign.expires_at);

    const existing = await this.db.query(
      "SELECT i.* FROM invites i JOIN campaigns c ON c.id = i.campaign_id JOIN organization_members om ON om.org_id = c.organization_id WHERE i.campaign_id = $1 AND i.candidate_id = $2 AND om.user_id = $3 AND i.status = 'PENDING' AND i.expires_at > NOW() ORDER BY i.created_at DESC LIMIT 1",
      [dto.campaign_id, dto.candidate_id, userId],
    );
    if (existing.rows[0]) {
      return {
        ...existing.rows[0],
        invite_url: '/i/' + existing.rows[0].token,
      };
    }

    const requestedExpiry = dto.expires_at
      ? new Date(dto.expires_at)
      : new Date(Date.now() + 7 * 24 * 60 * 60 * 1000);
    const campaignExpiry = campaign.expires_at
      ? new Date(campaign.expires_at)
      : null;
    const expiresAt = new Date(
      campaignExpiry && campaignExpiry.getTime() < requestedExpiry.getTime()
        ? campaignExpiry.getTime()
        : requestedExpiry.getTime(),
    ).toISOString();
    const token = crypto.randomBytes(32).toString('base64url');

    const questions = await this.db.query(
      `SELECT question_text, expected_answer, language, source, sort_order,
              question_bank_item_id
       FROM campaign_questions
       WHERE campaign_id = $1
       ORDER BY sort_order ASC, created_at ASC`,
      [dto.campaign_id],
    );
    if (questions.rows.length === 0) {
      throw new BadRequestException(
        'Campaign needs at least one interview question before generating invites',
      );
    }
    const questionsSnapshot = questions.rows.map((q, index) => ({
      question_text: q.question_text,
      expected_answer: q.expected_answer ?? '',
      language: q.language,
      source: q.source,
      sort_order: q.sort_order ?? index,
      question_bank_item_id: q.question_bank_item_id,
    }));

    const result = await this.db.query(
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
        dto.campaign_id,
        dto.candidate_id,
        token,
        expiresAt,
        userId,
        JSON.stringify(questionsSnapshot),
      ],
    );
    if (!result.rows[0]) {
      throw new NotFoundException(
        'Published campaign candidate not found or access denied',
      );
    }
    await this.db.query(
      `UPDATE campaign_candidates SET status = 'PENDING'
       WHERE campaign_id = $1 AND candidate_id = $2`,
      [dto.campaign_id, dto.candidate_id],
    );
    const inviteUrl = `/i/${result.rows[0].token}`;
    return {
      ...result.rows[0],
      invite_url: inviteUrl,
    };
  }

  async verify(token: string) {
    await this.expireIfNeeded(token);
    const result = await this.db.query(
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
    if (!result.rows[0]) throw new NotFoundException('Invite not found');
    const invite = result.rows[0];
    return {
      status: invite.status,
      campaign_title: invite.title,
      organization_name: invite.organization_name,
      screen_recording: invite.screen_record_optional === true,
      candidate_email_hint: this.maskEmail(invite.email),
      requires_auth: true,
      expires_at: invite.expires_at,
      // Interview language chosen by HR — drives the candidate-facing UI copy.
      language: (invite.language_preference as string) || 'en',
    };
  }

  async claim(token: string, user: JwtPayload) {
    const client = await this.db.getClient();
    try {
      await client.query('BEGIN');
      const result = await client.query(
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
      if (!result.rows[0]) throw new NotFoundException('Invite not found');
      const invite = result.rows[0];

      if (new Date(invite.expires_at).getTime() <= Date.now()) {
        await client.query(
          `UPDATE invites SET status = 'EXPIRED' WHERE id = $1`,
          [invite.id],
        );
        await client.query(
          `UPDATE campaign_candidates SET status = 'EXPIRED'
           WHERE campaign_id = $1 AND candidate_id = $2`,
          [invite.campaign_id, invite.candidate_id],
        );
        await client.query('COMMIT');
        throw new GoneException('Invite has expired');
      }
      if (invite.status === 'REVOKED') {
        throw new GoneException('Invite has been revoked');
      }
      if (invite.status === 'EXPIRED') {
        throw new GoneException('Invite has expired');
      }
      if (invite.status === 'COMPLETED') {
        throw new GoneException('Interview is already complete');
      }
      if (invite.email.toLowerCase() !== user.email.toLowerCase()) {
        throw new ForbiddenException(
          'Authenticated account email does not match the candidate',
        );
      }
      if (invite.user_id && invite.user_id !== user.sub) {
        throw new ForbiddenException('Candidate is linked to another account');
      }
      if (!invite.job_description_id) {
        throw new BadRequestException(
          'Campaign needs a job description before an interview can start',
        );
      }

      await client.query(`UPDATE candidates SET user_id = $1 WHERE id = $2`, [
        user.sub,
        invite.candidate_id,
      ]);

      let sessionId = invite.session_id as string | null;
      let createdNewSession = false;

      // Prior attempt aborted by infrastructure (AI down, etc.) — issue a fresh
      // session so the candidate can retry. Do not reuse system_failed rows.
      if (sessionId) {
        const prior = await client.query(
          `SELECT status FROM interview_sessions WHERE id = $1`,
          [sessionId],
        );
        if (prior.rows[0]?.status === 'system_failed') {
          this.logger.warn(
            `Invite ${invite.id} linked to system_failed session ${sessionId}; creating a new session for retry`,
          );
          sessionId = null;
        }
      }

      if (!sessionId) {
        const session = await client.query(
          `INSERT INTO interview_sessions
           (user_id, job_description_id, cv_document_id, language_preference,
            status, campaign_id, candidate_id, invite_id, started_at)
           VALUES ($1,$2,$3,$4,'created',$5,$6,$7,NOW()) RETURNING id`,
          [
            user.sub,
            invite.job_description_id,
            invite.cv_document_id,
            invite.language_preference,
            invite.campaign_id,
            invite.candidate_id,
            invite.id,
          ],
        );
        sessionId = session.rows[0].id;
        createdNewSession = true;
        await this.outbox.publishEvent(client, {
          aggregateType: 'session',
          aggregateId: sessionId!,
          eventType: 'session.created',
          topic: 'session.created',
          payload: {
            sessionId,
            userId: user.sub,
            campaignId: invite.campaign_id,
            candidateId: invite.candidate_id,
            inviteId: invite.id,
            jdId: invite.job_description_id,
            cvId: invite.cv_document_id,
            languagePreference: invite.language_preference,
            timestamp: new Date().toISOString(),
          },
        });
      }

      await client.query(
        `UPDATE invites SET status = 'IN_PROGRESS', session_id = $1,
         consumed_at = COALESCE(consumed_at, NOW()) WHERE id = $2`,
        [sessionId, invite.id],
      );
      await client.query(
        `UPDATE campaign_candidates SET status = 'IN_PROGRESS'
         WHERE campaign_id = $1 AND candidate_id = $2`,
        [invite.campaign_id, invite.candidate_id],
      );
      await client.query('COMMIT');

      // Ensure the workflow for new and resumed claims. A retry of this
      // endpoint repairs a post-commit start failure from an earlier claim.
      if (sessionId) {
        try {
          await this.grpcClientService.callInitiateWorkflow({
            sessionId,
            userId: user.sub,
            jdId: invite.job_description_id,
            cvId: invite.cv_document_id ?? '',
            languagePreference: invite.language_preference,
            hasCv: !!invite.cv_document_id,
          });
        } catch (error) {
          const message =
            error instanceof Error ? error.message : String(error);
          this.logger.error(
            `Failed to ensure workflow for invite session ${sessionId}: ${message}`,
          );
          // The database commit cannot be rolled back here. The durable
          // session.created outbox event will retry asynchronously; return a
          // retryable HTTP error so the candidate is never told the room works
          // while its workflow engine is unavailable.
          throw new ServiceUnavailableException(
            'Interview engine is temporarily unavailable. Please try again shortly.',
          );
        }
      }

      const consentResult = await client.query(
        `SELECT mic, camera, screen, llm_processing, accepted_at
         FROM consents WHERE session_id = $1 AND user_id = $2`,
        [sessionId, user.sub],
      );
      const consentRow = consentResult.rows[0];
      const hasConsent = !!(
        consentRow &&
        consentRow.mic &&
        consentRow.camera &&
        consentRow.screen &&
        consentRow.llm_processing
      );

      const accessToken = this.jwtService.sign(
        {
          sub: user.sub,
          email: user.email,
          roles: user.roles,
          session_id: sessionId!,
          campaign_id: invite.campaign_id,
          candidate_id: invite.candidate_id,
          invite_id: invite.id,
        },
        SCOPED_SESSION_TTL_SECONDS,
      );
      return {
        access_token: accessToken,
        session_id: sessionId,
        // resume=true only when reusing an in-progress attempt, not a fresh retry
        resume: !!invite.session_id && !createdNewSession,
        // Interview language chosen by HR — drives the candidate-facing UI copy.
        language: (invite.language_preference as string) || 'en',
        has_consent: hasConsent,
        consent_accepted_at: hasConsent ? consentRow.accepted_at : null,
      };
    } catch (error) {
      try {
        await client.query('ROLLBACK');
      } catch {
        this.logger.warn('Invite claim rollback was not required');
      }
      throw error;
    } finally {
      client.release();
    }
  }

  async revoke(userId: string, token: string) {
    const result = await this.db.query(
      `UPDATE invites i SET status = 'REVOKED'
       FROM campaigns c, organization_members om
       WHERE i.token = $1 AND c.id = i.campaign_id
         AND om.org_id = c.organization_id AND om.user_id = $2
         AND i.status IN ('PENDING', 'IN_PROGRESS')
       RETURNING i.*`,
      [token, userId],
    );
    if (!result.rows[0]) {
      throw new NotFoundException('Active invite not found or access denied');
    }
    await this.db.query(
      `UPDATE campaign_candidates SET status = 'REVOKED'
       WHERE campaign_id = $1 AND candidate_id = $2`,
      [result.rows[0].campaign_id, result.rows[0].candidate_id],
    );
    return result.rows[0];
  }

  private async expireIfNeeded(token: string) {
    await this.db.query(
      `UPDATE invites SET status = 'EXPIRED'
       WHERE token = $1 AND expires_at <= NOW()
         AND status IN ('PENDING', 'IN_PROGRESS')`,
      [token],
    );
  }

  private maskEmail(email: string) {
    const [local, domain] = email.split('@');
    return `${local.slice(0, 1)}${'*'.repeat(Math.max(2, local.length - 1))}@${domain}`;
  }
}
