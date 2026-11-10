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
  /** When set, an invite of another organization fails as not found. */
  organizationId?: string;
  /** Lock and re-check each invite (pending, open campaign, this mailed scope) inside its send transaction. */
  requireSendable?: 'all' | 'not_mailed' | 'mailed' | 'expiring';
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
export interface BulkAudienceCommand {
  actorUserId: string;
  organizationId: string;
  campaignId: string;
  mailed?: string;
  q?: string;
}
export interface BulkAudienceResult {
  campaign_id: string;
  eligible: number;
  max: number;
  skipped: {
    no_invite: number;
    not_pending: number;
    expired: number;
    revoked: number;
    already_mailed: number;
    missing_email: number;
    campaign_closed: number;
  };
  sample: Array<{
    candidate_id: string;
    full_name: string;
    email: string;
    invite_id: string;
  }>;
  /** sha256 of the invite ids by-filter would send; null above the cap. */
  audience_hash: string | null;
}
export interface BulkSendByFilterCommand extends BulkAudienceCommand {
  expectedCount: number;
  /** `audience_hash` HR confirmed; when set, the set must match exactly. */
  expectedHash?: string;
  subject?: string;
  body?: string;
  designHtml?: string;
  language?: 'vi' | 'en';
}
export interface BulkSendByFilterResult extends BulkSendResult {
  skipped_stale: number;
}
