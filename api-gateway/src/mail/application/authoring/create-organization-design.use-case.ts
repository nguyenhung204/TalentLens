import { Injectable, NotFoundException } from '@nestjs/common';
import { TransactionManager } from '../../../database';
import { MailAuthoringRepository } from '../../../database/repositories/mail-authoring.repository';
import { sanitizeMailDesignHtml, validateMailText } from '../../html-sanitizer';
import {
  MAIL_DESIGN_NAME_MAX,
  MAIL_STYLE_MAX,
} from '../../domain/mail-content-limits';

/** Stores a design owned by one organization (AI generated or hand written). */
@Injectable()
export class CreateOrganizationDesignUseCase {
  constructor(
    private readonly tx: TransactionManager,
    private readonly repository: MailAuthoringRepository,
  ) {}

  async execute(
    userId: string,
    input: {
      organizationId: string;
      name: string;
      language: 'en' | 'vi';
      html: string;
      style: string;
      source: 'AI_GENERATED' | 'CUSTOM';
    },
  ) {
    // Membership is enforced in the INSERT so organization ids from the client
    // cannot create resources in a different tenant.
    if (
      !(await this.repository.isOrganizationMember(
        userId,
        input.organizationId,
      ))
    )
      throw new NotFoundException('Organization not found');
    return this.tx.execute((client) =>
      this.repository.createOrganizationDesign(client, {
        organization_id: input.organizationId,
        name: validateMailText(input.name, 'Design name', MAIL_DESIGN_NAME_MAX),
        language: input.language,
        html: sanitizeMailDesignHtml(input.html),
        style: validateMailText(input.style, 'Style', MAIL_STYLE_MAX),
        source: input.source,
        userId,
      }),
    );
  }
}
