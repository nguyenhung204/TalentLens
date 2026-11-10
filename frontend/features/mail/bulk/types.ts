import type { BulkSendResult } from '@/features/mail/types';

/** Recipient scope of a campaign-wide invitation mail (`mailed` on the gateway). */
export type BulkScope = 'not_mailed' | 'mailed' | 'expiring' | 'all';

export const BULK_SCOPES: readonly BulkScope[] = ['not_mailed', 'mailed', 'expiring', 'all'];

/** Gateway cap per request, on both the by-filter and the hand-picked path. */
export const BULK_MAX_RECIPIENTS = 500;

export type BulkSkipReason =
  | 'no_invite'
  | 'not_pending'
  | 'expired'
  | 'revoked'
  | 'already_mailed'
  | 'missing_email'
  | 'campaign_closed';

/** `POST /mail/bulk-send/audience` response. */
export interface BulkAudience {
  campaign_id: string;
  eligible: number;
  /** sha256 of the invite ids a by-filter send would resolve; null above the 500 cap. */
  audience_hash?: string | null;
  max: number;
  skipped: Record<BulkSkipReason, number>;
  sample: Array<{ candidate_id: string; full_name: string; email: string; invite_id: string }>;
}

export interface BulkAudienceInput {
  organization_id: string;
  campaign_id: string;
  mailed: BulkScope;
  q?: string;
}

export interface BulkContent {
  subject?: string;
  body?: string;
  design_html?: string;
  language?: 'vi' | 'en';
}

export type BulkSendByFilterResult = BulkSendResult & { skipped_stale: number };

/** "Everyone matching the filter" or a hand-picked set of invites. */
export type BulkMode = 'filter' | 'manual';

/** A hand-picked recipient, kept across pages of the picker. */
export interface BulkRecipient {
  invite_id: string;
  candidate_id: string;
  full_name: string;
  email: string;
}
