import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { MailAuthoringRepository } from '../../../database/repositories/mail-authoring.repository';
import { sanitizeMailDesignHtml, validateMailText } from '../../html-sanitizer';
import type { MailContent } from '../../mail-authoring.types';
import {
  MAIL_BODY_MAX,
  MAIL_SUBJECT_MAX,
} from '../../domain/mail-content-limits';

/** Design shell a template or campaign mail is built from, with its provenance. */
export interface DesignSource {
  html: string;
  designVersionId?: string;
  organizationDesignId?: string;
  organizationId?: string;
}

/** Subject/body length limits; throws the BadRequest the API contract expects. */
export function validContent(content: MailContent): MailContent {
  return {
    subject: validateMailText(content.subject, 'Subject', MAIL_SUBJECT_MAX),
    body: validateMailText(content.body, 'Body', MAIL_BODY_MAX),
    language: content.language,
  };
}

/** An organization-scoped design may only be used inside its own tenant. */
export function assertTenantMatch(
  source: Pick<DesignSource, 'organizationId'>,
  organizationId: string,
): void {
  if (source.organizationId && source.organizationId !== organizationId)
    throw new NotFoundException('Organization mail design not found');
}

/** Resolves which design shell to use: released system design > organization design > supplied HTML. */
@Injectable()
export class DesignResolver {
  constructor(private readonly repository: MailAuthoringRepository) {}

  async resolve(
    userId: string,
    designVersionId?: string,
    organizationDesignId?: string,
    suppliedHtml?: string,
  ): Promise<DesignSource> {
    if (designVersionId) {
      const design = await this.repository.findReleasedDesign(designVersionId);
      if (!design)
        throw new NotFoundException('Released mail design not found');
      return { html: design.html, designVersionId: design.id };
    }
    if (organizationDesignId) {
      const design = await this.repository.findOrganizationDesign(
        userId,
        organizationDesignId,
      );
      if (!design)
        throw new NotFoundException('Organization mail design not found');
      return {
        html: design.html,
        organizationDesignId: design.id,
        organizationId: design.organization_id,
      };
    }
    if (suppliedHtml) return { html: sanitizeMailDesignHtml(suppliedHtml) };
    throw new BadRequestException(
      'Choose a released or organization mail design',
    );
  }
}
