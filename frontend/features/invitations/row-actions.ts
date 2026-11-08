import type { HrCandidateRow } from '@/features/hr-views/types';

/**
 * What one invitation row offers: at most one visible primary action, the
 * rest in the ⋯ menu. Pure so the action table (spec §4.3) is unit-tested.
 */
export type InvitationPrimary = 'create_send' | 'create_new_send' | 'send' | 'resend' | 'view_report';
export type InvitationMenuItem = 'open_link' | 'copy_link' | 'view_mail' | 'revoke';
export type InvitationBadge = 'not_published' | 'closed' | 'in_progress';

export interface InvitationActionPlan {
  primary: InvitationPrimary | null;
  /** Shown instead of a primary to say why there is none. */
  badge: InvitationBadge | null;
  menu: InvitationMenuItem[];
}

/** A delivery in one of these states counts as "the mail went out" (same set as the gateway's `mailed`). */
const MAIL_SUCCESS = new Set(['QUEUED', 'PROCESSING', 'RETRY_WAIT', 'SENT', 'DELIVERED']);

type Row = Pick<
  HrCandidateRow,
  'invite_state' | 'campaign_status' | 'campaign_expires_at' | 'last_mail_status' | 'report_ready'
>;

export function campaignIsOpen(row: Pick<Row, 'campaign_status' | 'campaign_expires_at'>, now: Date): boolean {
  if (row.campaign_status !== 'published') return false;
  return !row.campaign_expires_at || new Date(row.campaign_expires_at).getTime() > now.getTime();
}

const LINK_MENU: InvitationMenuItem[] = ['open_link', 'copy_link', 'view_mail', 'revoke'];

export function invitationRowActions(row: Row, now: Date): InvitationActionPlan {
  const hadMail = row.last_mail_status !== null;
  switch (row.invite_state) {
    case 'none':
    case 'expired':
    case 'revoked': {
      if (!campaignIsOpen(row, now)) {
        return { primary: null, badge: row.campaign_status === 'draft' ? 'not_published' : 'closed', menu: [] };
      }
      return {
        primary: row.invite_state === 'none' ? 'create_send' : 'create_new_send',
        badge: null,
        menu: hadMail ? ['view_mail'] : [],
      };
    }
    case 'pending': {
      const mailed = hadMail && MAIL_SUCCESS.has(String(row.last_mail_status).toUpperCase());
      return { primary: mailed ? 'resend' : 'send', badge: null, menu: [...LINK_MENU] };
    }
    case 'in_progress':
      return { primary: null, badge: 'in_progress', menu: [...LINK_MENU] };
    case 'completed':
      return { primary: row.report_ready ? 'view_report' : null, badge: null, menu: ['view_mail'] };
    default:
      return { primary: null, badge: null, menu: [] };
  }
}

/** Deep link to this candidate's mail history. */
export function mailHistoryHref(row: Pick<HrCandidateRow, 'campaign_id' | 'email'>): string {
  return `/mail?${new URLSearchParams({ campaign: row.campaign_id, q: row.email })}`;
}
