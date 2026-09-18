export type MailLanguage = 'en' | 'vi';
export type MailContent = {
  subject: string;
  body: string;
  language: MailLanguage;
};

export interface MailDesignVersion {
  id: string;
  design_id: string;
  design_name: string;
  version_number: number;
  html: string;
  style: string;
  language: MailLanguage;
  status: 'DRAFT' | 'RELEASED';
  released_at: string | null;
  created_at: string;
}

export interface OrganizationMailDesign {
  id: string;
  organization_id: string;
  name: string;
  html: string;
  style: string;
  language: MailLanguage;
  source: 'AI_GENERATED' | 'CUSTOM';
  created_at: string;
}

export interface MailCustomTemplate {
  id: string;
  organization_id: string;
  name: string;
  language: MailLanguage;
  design_html_snapshot: string;
  content_snapshot: MailContent;
  source_design_version_id: string | null;
  source_organization_design_id: string | null;
  created_at: string;
  updated_at: string;
}

export interface SystemMailTemplate {
  id: string;
  name: string;
  language: MailLanguage;
  design_version_id: string;
  design_html: string;
  content_snapshot: MailContent;
  released_at: string;
}

export interface CampaignMail {
  campaign_id: string;
  organization_id: string;
  design_html_snapshot: string;
  content_snapshot: MailContent;
  source_design_version_id: string | null;
  source_organization_design_id: string | null;
  source_custom_template_id: string | null;
  attached_at: string;
  updated_at: string;
}
