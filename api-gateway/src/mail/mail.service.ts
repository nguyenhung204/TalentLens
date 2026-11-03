import { Injectable } from '@nestjs/common';
import { GetInvitationEmailDraftsUseCase } from './application/get-invitation-email-drafts.use-case';
import { SendInvitationEmailUseCase } from './application/send-invitation-email.use-case';
import { BulkSendInvitationEmailsUseCase } from './application/bulk-send-invitation-emails.use-case';
import { PreviewMailUseCase } from './application/preview-mail.use-case';
import { ListMailDeliveriesUseCase } from './application/list-mail-deliveries.use-case';
import { ResendMailUseCase } from './application/resend-mail.use-case';
import type { RenderedInvitationMail } from './render';
import type {
  BulkSendInvitationEmailsCommand,
  BulkSendResult,
  GetInvitationEmailDraftsCommand,
  ListMailCommand,
  MailDeliveryCommand,
  MailDeliveryRow,
  PreviewMailCommand,
  SendInvitationEmailCommand,
} from './mail.types';

/** Facade kept for controllers and other modules; every method delegates to one use-case. */
@Injectable()
export class MailService {
  constructor(
    private readonly drafts: GetInvitationEmailDraftsUseCase,
    private readonly send: SendInvitationEmailUseCase,
    private readonly bulkSend: BulkSendInvitationEmailsUseCase,
    private readonly previewMail: PreviewMailUseCase,
    private readonly deliveries: ListMailDeliveriesUseCase,
    private readonly resendMail: ResendMailUseCase,
  ) {}

  getInvitationEmailDrafts(command: GetInvitationEmailDraftsCommand) {
    return this.drafts.execute(command);
  }

  sendInvitationEmail(
    command: SendInvitationEmailCommand,
  ): Promise<MailDeliveryRow> {
    return this.send.execute(command);
  }

  bulkSendInvitationEmails(
    command: BulkSendInvitationEmailsCommand,
  ): Promise<BulkSendResult> {
    return this.bulkSend.execute(command);
  }

  preview(command: PreviewMailCommand): Promise<RenderedInvitationMail> {
    return this.previewMail.execute(command);
  }

  list(command: ListMailCommand): Promise<MailDeliveryRow[]> {
    return this.deliveries.list(command);
  }

  get(command: MailDeliveryCommand): Promise<MailDeliveryRow> {
    return this.deliveries.get(command);
  }

  resend(command: MailDeliveryCommand): Promise<MailDeliveryRow> {
    return this.resendMail.execute(command);
  }
}
