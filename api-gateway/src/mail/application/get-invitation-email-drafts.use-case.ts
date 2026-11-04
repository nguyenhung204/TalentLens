import { Inject, Injectable } from '@nestjs/common';
import { GrpcClientService } from '../../grpc-client';
import { InvitationComposer } from './invitation-composer';
import type { InvitationDraftGenerator } from './ports';
import type { GetInvitationEmailDraftsCommand } from '../mail.types';

/** Asks the AI service for invitation drafts built from the real invite values. */
@Injectable()
export class GetInvitationEmailDraftsUseCase {
  constructor(
    private readonly composer: InvitationComposer,
    @Inject(GrpcClientService)
    private readonly grpc: InvitationDraftGenerator,
  ) {}

  async execute(command: GetInvitationEmailDraftsCommand) {
    const invite = await this.composer.loadInvite(
      command.inviteId,
      command.actorUserId,
    );
    return this.grpc.callGenerateInvitationEmailDrafts({
      inviteId: invite.invite_id,
      candidateName: invite.full_name,
      candidateEmail: invite.email,
      jobTitle: invite.campaign_title,
      organizationName: invite.organization_name,
      interviewUrl: this.composer.publicInviteUrl(invite.token),
      expiresAt: new Date(invite.expires_at).toISOString(),
      recruiterName: invite.recruiter_name,
      language: invite.language_preference ?? 'en',
    });
  }
}
