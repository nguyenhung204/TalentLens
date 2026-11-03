import { Injectable } from '@nestjs/common';
import { TransactionManager } from '../../../database';
import { MailAuthoringRepository } from '../../../database/repositories/mail-authoring.repository';
import { sanitizeMailDesignHtml, validateMailText } from '../../html-sanitizer';
import { MAIL_DESIGN_NAME_MAX } from '../../domain/mail-content-limits';

/** Admin creates a brand-new system design (first draft version). */
@Injectable()
export class CreateDesignDraftUseCase {
  constructor(
    private readonly tx: TransactionManager,
    private readonly repository: MailAuthoringRepository,
  ) {}

  execute(
    userId: string,
    input: { name: string; language: 'en' | 'vi'; html: string; style: string },
  ) {
    return this.tx.execute((client) =>
      this.repository.createDesignDraft(client, {
        ...input,
        name: validateMailText(input.name, 'Design name', MAIL_DESIGN_NAME_MAX),
        html: sanitizeMailDesignHtml(input.html),
        userId,
      }),
    );
  }
}
