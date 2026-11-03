import { Injectable } from '@nestjs/common';
import { InvitationComposer } from './invitation-composer';
import { previewTemplates } from '../domain/template-precedence';
import {
  clientDesign,
  sampleInvite,
  type PreviewInvite,
} from '../mail-invitation.helpers';
import {
  MAIL_STRINGS,
  resolveMailLanguage,
  type RenderedInvitationMail,
} from '../render';
import type { PreviewMailCommand } from '../mail.types';

/**
 * Renders with the exact code path used for sending, so the HR preview
 * shows what the candidate receives.  With an invite id the real invite
 * values (organisation, recruiter, link, expiry) are used.
 */
@Injectable()
export class PreviewMailUseCase {
  constructor(private readonly composer: InvitationComposer) {}

  async execute(command: PreviewMailCommand): Promise<RenderedInvitationMail> {
    let invite: PreviewInvite = sampleInvite(command.language);
    if (command.inviteId) {
      invite = await this.composer.loadInvite(
        command.inviteId,
        command.actorUserId,
      );
    }
    const language = resolveMailLanguage(
      command.language,
      invite.language_preference,
    );
    return this.composer.composeInvitation(invite, {
      language,
      ...previewTemplates({
        requestedSubject: command.subject,
        requestedBody: command.body,
        defaultSubject: MAIL_STRINGS[language].defaultSubject,
        defaultBody: MAIL_STRINGS[language].defaultBody,
        clientDesignHtml: clientDesign(command.designHtml),
      }),
    });
  }
}
