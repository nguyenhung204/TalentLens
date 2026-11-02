import type { MailStatus } from '../database/types/mail-delivery.types';
export { MAIL_STATUS } from '../database/types/mail-delivery.types';
export type {
  MailDeliveryRow,
  MailStatus,
} from '../database/types/mail-delivery.types';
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
