import {
  BadRequestException,
  ForbiddenException,
  GoneException,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
  ServiceUnavailableException,
  UnauthorizedException,
} from '@nestjs/common';
import { signWithFreshIdentity } from '../../auth/fresh-identity';
import { JwtService } from '../../auth/jwt.service';
import type { JwtPayload } from '../../auth/interfaces/jwt-payload.interface';
import { GrpcClientService } from '../../grpc-client';
import {
  ConsentRepository,
  InviteRepository,
  TransactionManager,
  UserRepository,
} from '../../database';
import { OutboxService } from '../../outbox';
import {
  isInviteExpired,
  SCOPED_SESSION_TTL_SECONDS,
} from '../domain/invite-expiry';
import type { WorkflowStarter } from './ports';

/**
 * Claim an invite for the authenticated candidate: one transaction creates or
 * resumes the interview session (outbox `session.created` inside it), then,
 * after commit, the workflow is ensured over gRPC and the scoped JWT signed.
 */
@Injectable()
export class ClaimInviteUseCase {
  private readonly logger = new Logger(ClaimInviteUseCase.name);

  constructor(
    private readonly invites: InviteRepository,
    private readonly consents: ConsentRepository,
    private readonly tx: TransactionManager,
    private readonly jwtService: JwtService,
    private readonly outbox: OutboxService,
    @Inject(GrpcClientService) private readonly workflow: WorkflowStarter,
    private readonly users: UserRepository,
  ) {}

  async execute(token: string, user: JwtPayload) {
    const claimed = await this.tx.execute(async (client) => {
      // lockForClaim (SELECT ... FOR UPDATE) PHẢI là câu đầu tiên trong tx:
      // N claim song song cùng token xếp hàng trên hàng invite; mọi quyết định
      // bên dưới đọc sau khi giữ khoá, nên request chờ thấy session_id đã
      // commit của request thắng và resume thay vì tạo session mới (I8).
      const invite = await this.invites.lockForClaim(client, token);
      if (!invite) throw new NotFoundException('Invite not found');

      // Lock state + roles from the DB, never the JWT (B1). Throws before
      // any write, so a locked account's claim leaves no trace (I3).
      const account = await this.users.findAuthStateForShare(client, user.sub);
      if (!account) throw new UnauthorizedException('User not found');
      if (account.disabled_at) throw accountDisabled();

      if (isInviteExpired(invite.expires_at)) {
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
      return {
        expired: false as const,
        invite,
        sessionId,
        createdNewSession,
        roles: account.roles,
      };
    });

    if (claimed.expired) {
      throw new GoneException('Invite has expired');
    }
    const { invite, sessionId, createdNewSession, roles } = claimed;

    // Ensure the workflow for new and resumed claims. A retry of this
    // endpoint repairs a post-commit start failure from an earlier claim.
    try {
      await this.workflow.callInitiateWorkflow({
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

    // Sign, then re-read the user: a lock or role change during the gRPC
    // call above never yields a 2 h token with stale roles (B6).
    const { token: accessToken } = await signWithFreshIdentity(
      { roles },
      () => this.users.findById(user.sub),
      (fresh) =>
        this.jwtService.sign(
          {
            sub: user.sub,
            email: user.email,
            roles: fresh,
            session_id: sessionId,
            campaign_id: invite.campaign_id,
            candidate_id: invite.candidate_id,
            invite_id: invite.id,
          },
          SCOPED_SESSION_TTL_SECONDS,
        ),
      () => {
        throw accountDisabled();
      },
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
}

function accountDisabled(): ForbiddenException {
  return new ForbiddenException('Account disabled');
}
