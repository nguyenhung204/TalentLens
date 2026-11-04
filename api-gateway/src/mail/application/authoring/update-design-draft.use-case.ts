import { Injectable, NotFoundException } from '@nestjs/common';
import { TransactionManager } from '../../../database';
import { MailAuthoringRepository } from '../../../database/repositories/mail-authoring.repository';
import { sanitizeMailDesignHtml, validateMailText } from '../../html-sanitizer';
import {
  MAIL_DESIGN_NAME_MAX,
  MAIL_STYLE_MAX,
} from '../../domain/mail-content-limits';

/** Edits a draft system design version; fields left out stay untouched. */
@Injectable()
export class UpdateDesignDraftUseCase {
  constructor(
    private readonly tx: TransactionManager,
    private readonly repository: MailAuthoringRepository,
  ) {}

  async execute(
    versionId: string,
    input: { name?: string; html?: string; style?: string },
  ) {
    const version = await this.tx.execute((client) =>
      this.repository.updateDraft(client, versionId, {
        name: input.name
          ? validateMailText(input.name, 'Design name', MAIL_DESIGN_NAME_MAX)
          : undefined,
        html: input.html ? sanitizeMailDesignHtml(input.html) : undefined,
        style: input.style
          ? validateMailText(input.style, 'Style', MAIL_STYLE_MAX)
          : undefined,
      }),
    );
    if (!version) throw new NotFoundException('Draft mail design not found');
    return version;
  }
}
