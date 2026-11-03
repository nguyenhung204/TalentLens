import { Injectable } from '@nestjs/common';
import { ListMailLibraryUseCase } from './application/authoring/list-mail-library.use-case';
import { CreateDesignDraftUseCase } from './application/authoring/create-design-draft.use-case';
import { CreateNextDraftUseCase } from './application/authoring/create-next-draft.use-case';
import { UpdateDesignDraftUseCase } from './application/authoring/update-design-draft.use-case';
import { ReleaseDesignUseCase } from './application/authoring/release-design.use-case';
import { CreateOrganizationDesignUseCase } from './application/authoring/create-organization-design.use-case';
import { CreateCustomTemplateUseCase } from './application/authoring/create-custom-template.use-case';
import { UpdateCustomTemplateUseCase } from './application/authoring/update-custom-template.use-case';
import {
  AttachCampaignMailUseCase,
  type AttachCampaignMailInput,
} from './application/authoring/attach-campaign-mail.use-case';
import type { MailContent } from './mail-authoring.types';

/** Facade kept for the controller and MailAiService; every method delegates to one use-case. */
@Injectable()
export class MailAuthoringService {
  constructor(
    private readonly library: ListMailLibraryUseCase,
    private readonly designDraft: CreateDesignDraftUseCase,
    private readonly nextDraft: CreateNextDraftUseCase,
    private readonly draftUpdate: UpdateDesignDraftUseCase,
    private readonly release: ReleaseDesignUseCase,
    private readonly organizationDesign: CreateOrganizationDesignUseCase,
    private readonly customTemplate: CreateCustomTemplateUseCase,
    private readonly customTemplateUpdate: UpdateCustomTemplateUseCase,
    private readonly campaignMail: AttachCampaignMailUseCase,
  ) {}

  listLibrary(userId: string) {
    return this.library.execute(userId);
  }

  listAdminDesigns() {
    return this.library.adminDesigns();
  }

  createDesignDraft(
    userId: string,
    input: { name: string; language: 'en' | 'vi'; html: string; style: string },
  ) {
    return this.designDraft.execute(userId, input);
  }

  createNextDraft(userId: string, designId: string) {
    return this.nextDraft.execute(userId, designId);
  }

  updateDesignDraft(
    versionId: string,
    input: { name?: string; html?: string; style?: string },
  ) {
    return this.draftUpdate.execute(versionId, input);
  }

  releaseDesign(versionId: string, actorUserId?: string) {
    return this.release.execute(versionId, actorUserId);
  }

  createOrganizationDesign(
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
    return this.organizationDesign.execute(userId, input);
  }

  createCustomTemplate(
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
    return this.customTemplate.execute(userId, input);
  }

  updateCustomTemplate(
    userId: string,
    id: string,
    input: { name?: string; content?: MailContent; html?: string },
  ) {
    return this.customTemplateUpdate.execute(userId, id, input);
  }

  attachCampaignMail(
    userId: string,
    campaignId: string,
    input: AttachCampaignMailInput,
  ) {
    return this.campaignMail.execute(userId, campaignId, input);
  }

  getCampaignMail(userId: string, campaignId: string) {
    return this.campaignMail.current(userId, campaignId);
  }
}
