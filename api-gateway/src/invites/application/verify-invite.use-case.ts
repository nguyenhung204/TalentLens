import { Injectable, NotFoundException } from '@nestjs/common';
import { InviteRepository } from '../../database';
import { maskEmail } from '../domain/email-mask';

/** Public (pre-auth) view of an invite; flips a due invite to EXPIRED first. */
@Injectable()
export class VerifyInviteUseCase {
  constructor(private readonly invites: InviteRepository) {}

  async execute(token: string) {
    await this.invites.expireByTokenIfDue(token);
    const invite = await this.invites.findVerificationView(token);
    if (!invite) throw new NotFoundException('Invite not found');
    return {
      status: invite.status,
      campaign_title: invite.title,
      organization_name: invite.organization_name,
      screen_recording: invite.screen_record_optional === true,
      candidate_email_hint: maskEmail(invite.email),
      requires_auth: true,
      expires_at: invite.expires_at,
      // Interview language chosen by HR — drives the candidate-facing UI copy.
      language: (invite.language_preference as string) || 'en',
    };
  }
}
