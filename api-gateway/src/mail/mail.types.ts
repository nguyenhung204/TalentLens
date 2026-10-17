export const MAIL_STATUS = {
  QUEUED: 'QUEUED',
  PROCESSING: 'PROCESSING',
  SENT: 'SENT',
  DELIVERED: 'DELIVERED',
  BOUNCED: 'BOUNCED',
  COMPLAINED: 'COMPLAINED',
  RETRY_WAIT: 'RETRY_WAIT',
  FAILED: 'FAILED',
} as const;
export type MailStatus = (typeof MAIL_STATUS)[keyof typeof MAIL_STATUS];
export type MailQueueAction = 'pause' | 'resume' | 'retry-failed';
export interface GetInvitationEmailDraftsCommand {
  inviteId: string;
  actorUserId: string;
}
export interface SendInvitationEmailCommand {
  inviteId: string;
  actorUserId: string;
  subject: string;
  body: string;
}
export interface BulkSendInvitationEmailsCommand {
  actorUserId: string;
  inviteIds: string[];
  subject?: string;
  body?: string;
  designHtml?: string;
  /** Language of the composed mail; drives the CTA label and date format. */
  language?: 'vi' | 'en';
}
export interface PreviewMailCommand {
  actorUserId: string;
  inviteId?: string;
  subject?: string;
  body?: string;
  designHtml?: string;
  language?: 'vi' | 'en';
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
export interface MailListQuery {
  status?: MailStatus;
  campaign_id?: string;
  candidate?: string;
}
export interface ListMailCommand {
  userId: string;
  query: MailListQuery;
}
export interface MailDeliveryCommand {
  userId: string;
  deliveryId: string;
}
export interface AdminQueueActionCommand {
  userId: string;
  action: MailQueueAction;
}
export interface MailDeliveryRow {
  id: string;
  organization_id: string;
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
  idempotency_key: string;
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
