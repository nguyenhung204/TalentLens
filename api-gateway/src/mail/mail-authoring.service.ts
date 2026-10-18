import {
  BadRequestException,
  Injectable,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import { TransactionManager } from '../database';
import { AdminAuditService } from '../admin-ops/admin-audit.service';
import { MailAuthoringRepository } from '../database/repositories/mail-authoring.repository';
import { sanitizeMailDesignHtml, validateMailText } from './html-sanitizer';
import type { MailContent } from './mail-authoring.types';

@Injectable()
export class MailAuthoringService {
  constructor(
    private readonly tx: TransactionManager,
    private readonly repository: MailAuthoringRepository,
    @Optional() private readonly audit?: AdminAuditService,
  ) {}

  listLibrary(userId: string) {
    return Promise.all([
      this.repository.listReleasedDesigns(),
      this.repository.listSystemTemplates(),
      this.repository.listOrganizationDesigns(userId),
      this.repository.listCustomTemplates(userId),
    ]).then(
      ([
        system_designs,
        system_templates,
        organization_designs,
        custom_templates,
      ]) => ({
        system_designs,
        system_templates,
        organization_designs,
        custom_templates,
      }),
    );
  }

  listAdminDesigns() {
    return this.repository.listAdminDesigns();
  }

  createDesignDraft(
    userId: string,
    input: { name: string; language: 'en' | 'vi'; html: string; style: string },
  ) {
    return this.tx.execute((client) =>
      this.repository.createDesignDraft(client, {
        ...input,
        name: validateMailText(input.name, 'Design name', 255),
        html: sanitizeMailDesignHtml(input.html),
        userId,
      }),
    );
  }

  async createNextDraft(userId: string, designId: string) {
    const version = await this.tx.execute((client) =>
      this.repository.createDraftVersion(client, designId, userId),
    );
    if (!version) throw new NotFoundException('Mail design not found');
    return version;
  }

  async updateDesignDraft(
    versionId: string,
    input: { name?: string; html?: string; style?: string },
  ) {
    const version = await this.tx.execute((client) =>
      this.repository.updateDraft(client, versionId, {
        name: input.name
          ? validateMailText(input.name, 'Design name', 255)
          : undefined,
        html: input.html ? sanitizeMailDesignHtml(input.html) : undefined,
        style: input.style
          ? validateMailText(input.style, 'Style', 50)
          : undefined,
      }),
    );
    if (!version) throw new NotFoundException('Draft mail design not found');
    return version;
  }

  async releaseDesign(versionId: string, actorUserId?: string) {
    const version = await this.tx.execute(async (client) => {
      const released = await this.repository.releaseVersion(client, versionId);
      if (released && actorUserId && this.audit) {
        await this.audit.record(
          {
            actorUserId,
            action: 'mail_design.release',
            entityType: 'mail_design_version',
            entityId: released.id,
            payload: {
              designId: released.design_id,
              designName: released.design_name,
              versionNumber: released.version_number,
              style: released.style,
              language: released.language,
            },
          },
          client,
        );
      }
      return released;
    });
    if (!version)
      throw new BadRequestException('Only a draft mail design can be released');
    return version;
  }

  async createOrganizationDesign(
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
        name: validateMailText(input.name, 'Design name', 255),
        language: input.language,
        html: sanitizeMailDesignHtml(input.html),
        style: validateMailText(input.style, 'Style', 50),
        source: input.source,
        userId,
      }),
    );
  }

  async createCustomTemplate(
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
    const content = this.validContent(input.content);
    const design = await this.resolveDesign(
      userId,
      input.designVersionId,
      input.organizationDesignId,
      input.html,
    );
    if (design.organizationId && design.organizationId !== input.organizationId)
      throw new NotFoundException('Organization mail design not found');
    return this.tx.execute((client) =>
      this.repository.createCustomTemplate(client, {
        organizationId: input.organizationId,
        name: validateMailText(input.name, 'Template name', 255),
        language: content.language,
        html: design.html,
        content,
        designVersionId: design.designVersionId,
        organizationDesignId: design.organizationDesignId,
        userId,
      }),
    );
  }

  async updateCustomTemplate(
    userId: string,
    id: string,
    input: { name?: string; content?: MailContent; html?: string },
  ) {
    const updated = await this.tx.execute((client) =>
      this.repository.updateCustomTemplate(client, userId, id, {
        name: input.name
          ? validateMailText(input.name, 'Template name', 255)
          : undefined,
        html: input.html ? sanitizeMailDesignHtml(input.html) : undefined,
        content: input.content ? this.validContent(input.content) : undefined,
      }),
    );
    if (!updated) throw new NotFoundException('Custom mail template not found');
    return updated;
  }

  async attachCampaignMail(
    userId: string,
    campaignId: string,
    input: {
      content: MailContent;
      designVersionId?: string;
      organizationDesignId?: string;
      customTemplateId?: string;
      designHtml?: string;
      saveAsCustomTemplate?: boolean;
      customTemplateName?: string;
    },
  ) {
    const campaign = await this.repository.getCampaignOrganization(
      userId,
      campaignId,
    );
    if (!campaign) throw new NotFoundException('Campaign not found');
    const content = this.validContent(input.content);
    let source: {
      html: string;
      designVersionId?: string;
      organizationDesignId?: string;
      organizationId?: string;
    };
    let sourceCustomTemplateId: string | undefined;
    if (input.customTemplateId) {
      const template = await this.repository.findCustomTemplate(
        userId,
        input.customTemplateId,
      );
      if (!template)
        throw new NotFoundException('Custom mail template not found');
      if (template.organization_id !== campaign.organization_id)
        throw new NotFoundException('Custom mail template not found');
      source = {
        html: template.design_html_snapshot,
        designVersionId: template.source_design_version_id ?? undefined,
        organizationDesignId:
          template.source_organization_design_id ?? undefined,
        organizationId: template.organization_id,
      };
      sourceCustomTemplateId = template.id;
    } else {
      source = await this.resolveDesign(
        userId,
        input.designVersionId,
        input.organizationDesignId,
      );
    }
    if (
      source.organizationId &&
      source.organizationId !== campaign.organization_id
    )
      throw new NotFoundException('Organization mail design not found');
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
            255,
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

  getCampaignMail(userId: string, campaignId: string) {
    return this.repository.findCampaignMail(userId, campaignId);
  }

  private validContent(content: MailContent): MailContent {
    return {
      subject: validateMailText(content.subject, 'Subject', 998),
      body: validateMailText(content.body, 'Body', 100_000),
      language: content.language,
    };
  }

  private async resolveDesign(
    userId: string,
    designVersionId?: string,
    organizationDesignId?: string,
    suppliedHtml?: string,
  ): Promise<{
    html: string;
    designVersionId?: string;
    organizationDesignId?: string;
    organizationId?: string;
  }> {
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
