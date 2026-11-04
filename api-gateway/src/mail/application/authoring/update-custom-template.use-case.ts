import { Injectable, NotFoundException } from '@nestjs/common';
import { TransactionManager } from '../../../database';
import { MailAuthoringRepository } from '../../../database/repositories/mail-authoring.repository';
import { sanitizeMailDesignHtml, validateMailText } from '../../html-sanitizer';
import type { MailContent } from '../../mail-authoring.types';
import { MAIL_TEMPLATE_NAME_MAX } from '../../domain/mail-content-limits';
import { validContent } from './design-resolver';

/** Edits an organization template; fields left out stay untouched. */
@Injectable()
export class UpdateCustomTemplateUseCase {
  constructor(
    private readonly tx: TransactionManager,
    private readonly repository: MailAuthoringRepository,
  ) {}

  async execute(
    userId: string,
    id: string,
    input: { name?: string; content?: MailContent; html?: string },
  ) {
    const updated = await this.tx.execute((client) =>
      this.repository.updateCustomTemplate(client, userId, id, {
        name: input.name
          ? validateMailText(
              input.name,
              'Template name',
              MAIL_TEMPLATE_NAME_MAX,
            )
          : undefined,
        html: input.html ? sanitizeMailDesignHtml(input.html) : undefined,
        content: input.content ? validContent(input.content) : undefined,
      }),
    );
    if (!updated) throw new NotFoundException('Custom mail template not found');
    return updated;
  }
}
