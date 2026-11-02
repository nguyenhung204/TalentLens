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
import {
  ConsentRepository,
  InviteRepository,
  TransactionManager,
} from '../database';
import { OutboxService } from '../outbox';
import { GenerateInviteDto } from './dto';
import { assertCampaignNotExpired } from '../campaigns/campaign-expiration';

export const SCOPED_SESSION_TTL_SECONDS = 2 * 60 * 60; // 2 hours

@Injectable()
export class InvitesService {
  private readonly logger = new Logger(InvitesService.name);

  constructor(
    private readonly invites: InviteRepository,
    private readonly consents: ConsentRepository,
    private readonly tx: TransactionManager,
    private readonly jwtService: JwtService,
    private readonly outbox: OutboxService,
    private readonly grpcClientService: GrpcClientService,
  ) {}

  async generate(userId: string, dto: GenerateInviteDto) {
    const campaign = await this.invites.findCampaignForMember(
      dto.campaign_id,
      userId,
    );
    if (!campaign) {
      throw new NotFoundException('Campaign not found or access denied');
    }
    if (campaign.status !== 'published') {
      throw new BadRequestException(
        'Campaign must be published before generating invites',
      );
    }
    assertCampaignNotExpired(campaign.expires_at);

    const existing = await this.invites.findPendingForMember(
      dto.campaign_id,
      dto.candidate_id,
      userId,
    );
    if (existing) {
      return {
        ...existing,
        invite_url: '/i/' + existing.token,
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

    const questions = await this.invites.listCampaignQuestions(dto.campaign_id);
    if (questions.length === 0) {
      throw new BadRequestException(
        'Campaign needs at least one interview question before generating invites',
      );
    }
    const questionsSnapshot = questions.map((q, index) => ({
      question_text: q.question_text,
      expected_answer: q.expected_answer ?? '',
      language: q.language,
      source: q.source,
      sort_order: q.sort_order ?? index,
      question_bank_item_id: q.question_bank_item_id,
    }));

    const created = await this.invites.createIfPublishedForMember({
      campaignId: dto.campaign_id,
      candidateId: dto.candidate_id,
      token,
      expiresAt,
      userId,
      questionsSnapshotJson: JSON.stringify(questionsSnapshot),
    });
    if (!created) {
      throw new NotFoundException(
        'Published campaign candidate not found or access denied',
      );
    }
    await this.invites.setCandidateStatus(
      dto.campaign_id,
      dto.candidate_id,
      'PENDING',
    );
    const inviteUrl = `/i/${created.token}`;
    return {
      ...created,
      invite_url: inviteUrl,
    };
  }

  async verify(token: string) {
    await this.expireIfNeeded(token);
    const invite = await this.invites.findVerificationView(token);
    if (!invite) throw new NotFoundException('Invite not found');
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
    const claimed = await this.tx.execute(async (client) => {
      const invite = await this.invites.lockForClaim(client, token);
      if (!invite) throw new NotFoundException('Invite not found');

      if (new Date(invite.expires_at).getTime() <= Date.now()) {
        await this.invites.markExpired(client, invite.id);
        await this.invites.setCandidateStatus(
          invite.campaign_id,
          invite.candidate_id,
          'EXPIRED',
          client,
        );
        // Commit the expiry, then surface 410 outside the transaction.
        return { expired: true as const };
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

      await this.invites.linkCandidateToUser(
        client,
        invite.candidate_id,
        user.sub,
      );

      let sessionId = invite.session_id;
      let createdNewSession = false;

      // Prior attempt aborted by infrastructure (AI down, etc.) — issue a fresh
      // session so the candidate can retry. Do not reuse system_failed rows.
      if (sessionId) {
        const priorStatus = await this.invites.findSessionStatus(
          client,
          sessionId,
        );
        if (priorStatus === 'system_failed') {
          this.logger.warn(
            `Invite ${invite.id} linked to system_failed session ${sessionId}; creating a new session for retry`,
          );
          sessionId = null;
        }
      }

      if (!sessionId) {
        sessionId = await this.invites.createClaimSession(client, {
          userId: user.sub,
          jobDescriptionId: invite.job_description_id,
          cvDocumentId: invite.cv_document_id,
          languagePreference: invite.language_preference,
          campaignId: invite.campaign_id,
          candidateId: invite.candidate_id,
          inviteId: invite.id,
        });
        createdNewSession = true;
        await this.outbox.publishEvent(client, {
          aggregateType: 'session',
          aggregateId: sessionId,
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

      await this.invites.markInProgress(client, invite.id, sessionId);
      await this.invites.setCandidateStatus(
        invite.campaign_id,
        invite.candidate_id,
        'IN_PROGRESS',
        client,
      );
      return { expired: false as const, invite, sessionId, createdNewSession };
    });

    if (claimed.expired) {
      throw new GoneException('Invite has expired');
    }
    const { invite, sessionId, createdNewSession } = claimed;

    // Ensure the workflow for new and resumed claims. A retry of this
    // endpoint repairs a post-commit start failure from an earlier claim.
    try {
      await this.grpcClientService.callInitiateWorkflow({
        sessionId,
        userId: user.sub,
        jdId: invite.job_description_id!,
        cvId: invite.cv_document_id ?? '',
        languagePreference: invite.language_preference,
        hasCv: !!invite.cv_document_id,
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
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

    const consentRow = await this.consents.findFlags(sessionId, user.sub);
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
        session_id: sessionId,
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
  }

  async revoke(userId: string, token: string) {
    const revoked = await this.invites.revokeActiveForMember(token, userId);
    if (!revoked) {
      throw new NotFoundException('Active invite not found or access denied');
    }
    await this.invites.setCandidateStatus(
      revoked.campaign_id,
      revoked.candidate_id,
      'REVOKED',
    );
    return revoked;
  }

  private async expireIfNeeded(token: string) {
    await this.invites.expireByTokenIfDue(token);
  }

  private maskEmail(email: string) {
    const [local, domain] = email.split('@');
    return `${local.slice(0, 1)}${'*'.repeat(Math.max(2, local.length - 1))}@${domain}`;
  }
}
