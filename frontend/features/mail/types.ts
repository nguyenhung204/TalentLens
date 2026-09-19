export type MailStatus =
  | 'QUEUED'
  | 'PROCESSING'
  | 'SENT'
  | 'DELIVERED'
  | 'BOUNCED'
  | 'COMPLAINED'
  | 'RETRY_WAIT'
  | 'FAILED';

export interface MailDelivery {
  id: string;
  invite_id: string | null;
  campaign_id: string | null;
  candidate_id: string | null;
  recipient: string;
  sender: string;
  reply_to: string | null;
  subject: string;
  body: string;
  html_body: string | null;
  provider: string;
  provider_message_id: string | null;
  status: MailStatus;
  attempts: number;
  queued_at: string;
  processing_at: string | null;
  sent_at: string | null;
  delivered_at: string | null;
  failed_at: string | null;
  last_error: string | null;
  created_at: string;
  updated_at: string;
  candidate_name?: string;
  campaign_title?: string;
}

export interface MailDesignVersion {
  id: string;
  design_id: string;
  design_name: string;
  version_number: number;
  html: string;
  style: string;
  language: 'en' | 'vi';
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
  language: 'en' | 'vi';
  source: 'AI_GENERATED' | 'CUSTOM';
  created_at: string;
}

export interface MailCustomTemplate {
  id: string;
  organization_id: string;
  name: string;
  language: 'en' | 'vi';
  design_html_snapshot: string;
  content_snapshot: { subject: string; body: string; language: 'en' | 'vi' };
  source_design_version_id: string | null;
  source_organization_design_id: string | null;
  created_at: string;
  updated_at: string;
}

export interface MailLibrary {
  system_designs: MailDesignVersion[];
  system_templates: SystemMailTemplate[];
  organization_designs: OrganizationMailDesign[];
  custom_templates: MailCustomTemplate[];
}

export interface SystemMailTemplate {
  id: string;
  name: string;
  language: 'en' | 'vi';
  design_version_id: string;
  design_html: string;
  content_snapshot: { subject: string; body: string; language: 'en' | 'vi' };
  released_at: string;
}

export interface CampaignMailSnapshot {
  campaign_id: string;
  organization_id: string;
  design_html_snapshot: string;
  content_snapshot: { subject: string; body: string; language: 'en' | 'vi' };
  source_design_version_id: string | null;
  source_organization_design_id: string | null;
  source_custom_template_id: string | null;
  attached_at: string;
  updated_at: string;
}

export interface BulkSendItemResult {
  invite_id: string;
  candidate_id?: string;
  candidate_name?: string;
  recipient?: string;
  status: 'QUEUED' | 'FAILED';
  delivery_id?: string;
  error?: string;
}

export interface BulkSendResult {
  total: number;
  succeeded: number;
  failed: number;
  details: BulkSendItemResult[];
}
