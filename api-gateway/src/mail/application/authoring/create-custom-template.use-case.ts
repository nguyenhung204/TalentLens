import { Injectable, NotFoundException } from '@nestjs/common';
import { TransactionManager } from '../../../database';
import { MailAuthoringRepository } from '../../../database/repositories/mail-authoring.repository';
import { validateMailText } from '../../html-sanitizer';
import type { MailContent } from '../../mail-authoring.types';
import { MAIL_TEMPLATE_NAME_MAX } from '../../domain/mail-content-limits';
import {
  assertTenantMatch,
  DesignResolver,
  validContent,
} from './design-resolver';

/** Saves a reusable organization template (content + design snapshot). */
@Injectable()
export class CreateCustomTemplateUseCase {
  constructor(
    private readonly tx: TransactionManager,
    private readonly repository: MailAuthoringRepository,
    private readonly designs: DesignResolver,
  ) {}

  async execute(
    userId: string,
    input: {
      organizationId: string;
      name: string;
      content: MailContent;
      html: string;
      designVersionId?: string;
      organizationDesignId?: string;
    },
  ) {
    if (
      !(await this.repository.isOrganizationMember(
        userId,
        input.organizationId,
      ))
    )
      throw new NotFoundException('Organization not found');
    const content = validContent(input.content);
    const design = await this.designs.resolve(
      userId,
      input.designVersionId,
      input.organizationDesignId,
      input.html,
    );
    assertTenantMatch(design, input.organizationId);
    return this.tx.execute((client) =>
      this.repository.createCustomTemplate(client, {
        organizationId: input.organizationId,
        name: validateMailText(
          input.name,
          'Template name',
          MAIL_TEMPLATE_NAME_MAX,
        ),
        language: content.language,
        html: design.html,
        content,
        designVersionId: design.designVersionId,
        organizationDesignId: design.organizationDesignId,
        userId,
      }),
    );
  }
}
