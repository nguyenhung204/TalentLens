import { describe, expect, it } from 'vitest';
import { campaignIsOpen, invitationRowActions, mailHistoryHref } from '@/features/invitations/row-actions';

const NOW = new Date('2026-11-08T10:00:00Z');
const LINK_MENU = ['open_link', 'copy_link', 'view_mail', 'revoke'];

function row(overrides: Partial<Parameters<typeof invitationRowActions>[0]> = {}) {
  return {
    invite_state: 'none' as const,
    campaign_status: 'published',
    campaign_expires_at: '2026-12-01T00:00:00Z',
    last_mail_status: null,
    report_ready: false,
    ...overrides,
  };
}

/** AC5.1: the seven rows of the action table in spec §4.3. */
describe('invitationRowActions', () => {
  it('1. none + open campaign → "Tạo & gửi", menu only has mail when one was sent', () => {
    expect(invitationRowActions(row(), NOW)).toEqual({ primary: 'create_send', badge: null, menu: [] });
    expect(invitationRowActions(row({ last_mail_status: 'FAILED' }), NOW).menu).toEqual(['view_mail']);
  });

  it('2. expired / revoked + open campaign → "Tạo link mới & gửi"', () => {
    for (const state of ['expired', 'revoked'] as const) {
      expect(invitationRowActions(row({ invite_state: state, last_mail_status: 'SENT' }), NOW)).toEqual({
        primary: 'create_new_send', badge: null, menu: ['view_mail'],
      });
    }
  });

  it('3. none / expired / revoked + campaign not open → no primary, reason badge, empty menu', () => {
    expect(invitationRowActions(row({ campaign_status: 'draft' }), NOW)).toEqual({ primary: null, badge: 'not_published', menu: [] });
    expect(invitationRowActions(row({ invite_state: 'expired', campaign_status: 'closed' }), NOW))
      .toEqual({ primary: null, badge: 'closed', menu: [] });
    expect(invitationRowActions(row({ invite_state: 'revoked', campaign_expires_at: '2026-11-01T00:00:00Z' }), NOW))
      .toEqual({ primary: null, badge: 'closed', menu: [] });
  });

  it('4. pending without a successful mail → "Gửi lời mời" + link menu', () => {
    for (const mail of [null, 'FAILED', 'BOUNCED', 'COMPLAINED']) {
      expect(invitationRowActions(row({ invite_state: 'pending', last_mail_status: mail }), NOW)).toEqual({
        primary: 'send', badge: null, menu: LINK_MENU,
      });
    }
  });

  it('5. pending with a successful mail → "Gửi lại" + link menu', () => {
    for (const mail of ['SENT', 'DELIVERED', 'QUEUED']) {
      expect(invitationRowActions(row({ invite_state: 'pending', last_mail_status: mail }), NOW)).toEqual({
        primary: 'resend', badge: null, menu: LINK_MENU,
      });
    }
  });

  it('6. in_progress → no primary, "Đang phỏng vấn" badge, link menu', () => {
    expect(invitationRowActions(row({ invite_state: 'in_progress', campaign_status: 'closed' }), NOW)).toEqual({
      primary: null, badge: 'in_progress', menu: LINK_MENU,
    });
  });

  it('7. completed → "Xem báo cáo" only when the report is ready; menu has mail', () => {
    expect(invitationRowActions(row({ invite_state: 'completed', report_ready: true }), NOW))
      .toEqual({ primary: 'view_report', badge: null, menu: ['view_mail'] });
    expect(invitationRowActions(row({ invite_state: 'completed' }), NOW))
      .toEqual({ primary: null, badge: null, menu: ['view_mail'] });
  });

  it('never more than one primary', () => {
    const states = ['none', 'pending', 'in_progress', 'completed', 'expired', 'revoked'] as const;
    for (const invite_state of states) {
      const plan = invitationRowActions(row({ invite_state }), NOW);
      expect(typeof plan.primary === 'string' || plan.primary === null).toBe(true);
    }
  });
});

describe('helpers', () => {
  it('campaign is open only when published and not past its expiry', () => {
    expect(campaignIsOpen({ campaign_status: 'published', campaign_expires_at: null }, NOW)).toBe(true);
    expect(campaignIsOpen({ campaign_status: 'published', campaign_expires_at: NOW.toISOString() }, NOW)).toBe(false);
    expect(campaignIsOpen({ campaign_status: 'draft', campaign_expires_at: null }, NOW)).toBe(false);
  });

  it('"Xem mail" deep-links to the mail history of that campaign + email', () => {
    expect(mailHistoryHref({ campaign_id: 'c-1', email: 'a+b@x.vn' })).toBe('/mail?campaign=c-1&q=a%2Bb%40x.vn');
  });
});
