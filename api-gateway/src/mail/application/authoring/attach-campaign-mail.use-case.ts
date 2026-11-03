import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { TransactionManager } from '../../../database';
import { MailAuthoringRepository } from '../../../database/repositories/mail-authoring.repository';
import { sanitizeMailDesignHtml, validateMailText } from '../../html-sanitizer';
import type { MailContent } from '../../mail-authoring.types';
import { MAIL_TEMPLATE_NAME_MAX } from '../../domain/mail-content-limits';
import {
  assertTenantMatch,
  DesignResolver,
  validContent,
  type DesignSource,
} from './design-resolver';

export interface AttachCampaignMailInput {
  content: MailContent;
  designVersionId?: string;
  organizationDesignId?: string;
  customTemplateId?: string;
  designHtml?: string;
  saveAsCustomTemplate?: boolean;
  customTemplateName?: string;
}

/** Pins the invitation mail (content + design snapshot) a campaign sends with. */
@Injectable()
export class AttachCampaignMailUseCase {
  constructor(
    private readonly tx: TransactionManager,
    private readonly repository: MailAuthoringRepository,
    private readonly designs: DesignResolver,
  ) {}

  /** Current campaign mail, if any (pool read, no transaction). */
  current(userId: string, campaignId: string) {
    return this.repository.findCampaignMail(userId, campaignId);
  }

  async execute(
    userId: string,
    campaignId: string,
    input: AttachCampaignMailInput,
  ) {
    const campaign = await this.repository.getCampaignOrganization(
      userId,
      campaignId,
    );
    if (!campaign) throw new NotFoundException('Campaign not found');
    const content = validContent(input.content);
    const { source, sourceCustomTemplateId } = await this.sourceFor(
      userId,
      campaign.organization_id,
      input,
    );
    assertTenantMatch(source, campaign.organization_id);
    // Re-attaching an edited campaign mail must retain the snapshot the
    // recruiter is looking at.  Source ids remain useful provenance, but may
    // point at a reusable template that has changed since this campaign was
    // first attached.
    if (input.designHtml)
      source.html = sanitizeMailDesignHtml(input.designHtml);
    const campaignMail = await this.tx.execute(async (client) => {
      const attached = await this.repository.attachCampaignMail(client, {
        campaignId,
        userId,
        html: source.html,
        content,
        designVersionId: source.designVersionId,
        organizationDesignId: source.organizationDesignId,
        customTemplateId: sourceCustomTemplateId,
      });
      if (!attached) throw new NotFoundException('Campaign not found');
      if (input.saveAsCustomTemplate) {
        if (!input.customTemplateName)
          throw new BadRequestException('A custom template name is required');
        await this.repository.createCustomTemplate(client, {
          organizationId: attached.organization_id,
          name: validateMailText(
            input.customTemplateName,
            'Template name',
            MAIL_TEMPLATE_NAME_MAX,
          ),
          language: content.language,
          html: source.html,
          content,
          designVersionId: source.designVersionId,
          organizationDesignId: source.organizationDesignId,
          userId,
        });
      }
      return attached;
    });
    return campaignMail;
  }

  /** A custom template brings its own snapshot; otherwise a design is resolved. */
  private async sourceFor(
    userId: string,
    organizationId: string,
    input: AttachCampaignMailInput,
  ): Promise<{ source: DesignSource; sourceCustomTemplateId?: string }> {
    if (!input.customTemplateId) {
      return {
        source: await this.designs.resolve(
          userId,
          input.designVersionId,
          input.organizationDesignId,
        ),
      };
    }
    const template = await this.repository.findCustomTemplate(
      userId,
      input.customTemplateId,
    );
    if (!template)
      throw new NotFoundException('Custom mail template not found');
    if (template.organization_id !== organizationId)
      throw new NotFoundException('Custom mail template not found');
    return {
      source: {
        html: template.design_html_snapshot,
        designVersionId: template.source_design_version_id ?? undefined,
        organizationDesignId:
          template.source_organization_design_id ?? undefined,
        organizationId: template.organization_id,
      },
      sourceCustomTemplateId: template.id,
    };
  }
}
