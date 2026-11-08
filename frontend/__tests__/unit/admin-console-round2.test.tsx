import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import React from 'react';
import { render, screen } from '@testing-library/react';
import { I18nProvider, translate } from '@/lib/i18n';
import type { TFunction } from '@/lib/i18n';
import { auditLabel } from '@/features/admin/audit-labels';
import { buildStatusCards } from '@/features/admin/status-cards';
import { AdminApiError } from '@/features/admin/admin-request';
import { adminErrorText } from '@/components/admin/people/admin-error-text';
import { formatCompact } from '@/components/admin/charts/format';
import { LiveChart } from '@/components/admin/charts/live-chart';
import { clockOffsetMs, errorSample, sampleFromStatus } from '@/stores/ops-live-store';
import { apiFetch, LOGIN_NOTICE_KEY, onSessionRefreshed, refreshSession } from '@/lib/api-client';
import { useAuthStore } from '@/stores/auth-store';
import { healthyStatus } from './admin-ops-fixture';

/** Round-2 review fixes of job 005 (labels, links, formatting, clocks, session). */
const t: TFunction = ((key: string, params?: Record<string, string | number>) =>
  translate('vi', key, params)) as TFunction;

describe('audit labels for the new admin actions', () => {
  it.each([
    ['admin_user.lock', 'Khóa tài khoản'],
    ['admin_user.unlock', 'Mở khóa tài khoản'],
    ['admin_user.roles_change', 'Đổi vai trò'],
    ['rate_limit.update', 'Sửa giới hạn truy cập'],
    ['outbox.retry', 'Gửi lại sự kiện outbox'],
    ['dead_letter.replay', 'Phát lại sự kiện lỗi'],
  ])('%s -> %s', (action, label) => {
    expect(auditLabel(t, 'action', action)).toBe(label);
  });

  it('entities, unknown codes and empty values', () => {
    expect(auditLabel(t, 'entity', 'user')).toBe('Người dùng');
    expect(auditLabel(t, 'entity', 'event_dead_letter')).toBe('Sự kiện lỗi');
    expect(auditLabel(t, 'action', 'some.future_action')).toBe('some.future_action');
    expect(auditLabel(t, 'action', null)).toBe('-');
  });
});

describe('Overview outbox card', () => {
  it('links to the outbox page whenever it warns or errors', () => {
    const card = (pending: number, failed: number) =>
      buildStatusCards(healthyStatus({ outbox: { pending, failed, oldestPendingAt: null } })).find(
        (c) => c.key === 'outbox',
      )!;
    expect(card(0, 2).href).toBe('/admin/incidents/outbox');
    expect(card(100_000, 0).href).toBe('/admin/incidents/outbox');
    expect(card(0, 0).href).toBeUndefined();
  });
});

describe('admin error text', () => {
  it('never shows a raw server message; codes map to i18n', () => {
    expect(adminErrorText(t, new Error('Validation failed (uuid is expected)'), 'adminConsole.orgs.loadError')).toBe(
      t('adminConsole.orgs.loadError'),
    );
    expect(adminErrorText(t, new AdminApiError('x', 503, 'QUERY_TIMEOUT'), 'adminConsole.orgs.loadError')).toBe(
      'Truy vấn quá lâu. Hãy lọc theo ngày.',
    );
  });
});

describe('compact axis numbers', () => {
  it('shortens millions per locale and blanks non-numbers', () => {
    expect(formatCompact(1_234_567, 'vi')).toMatch(/^1,2\sTr$/);
    expect(formatCompact(1_234_567, 'en')).toBe('1.2M');
    expect(formatCompact(950, 'vi')).toBe('950');
    expect(formatCompact(Number.NaN, 'vi')).toBe('');
  });
});

describe('live buffer clock', () => {
  it('puts error samples on the server clock of the last success', () => {
    const status = healthyStatus({ collectedAt: '2026-11-08T03:00:00.000Z' });
    const clientReceived = Date.parse('2026-11-08T03:00:00.000Z') - 90_000; // client 90 s behind
    const offset = clockOffsetMs(status, clientReceived);
    expect(offset).toBe(90_000);
    const ok = sampleFromStatus(status);
    const gap = errorSample(clientReceived + 15_000 + offset);
    expect(gap.t - ok.t).toBe(15_000);
    expect(clockOffsetMs(healthyStatus({ collectedAt: 'garbage' }), clientReceived)).toBe(0);
  });
});

describe('live chart where every poll failed', () => {
  beforeEach(() => {
    vi.stubGlobal(
      'ResizeObserver',
      class {
        observe() {}
        unobserve() {}
        disconnect() {}
      },
    );
  });
  afterEach(() => vi.unstubAllGlobals());

  it('says no status could be read instead of an empty frame', () => {
    render(
      <I18nProvider forcedLocale="vi">
        <LiveChart
          title="Lag"
          samples={[errorSample(1_000), errorSample(16_000), errorSample(31_000)]}
          series={[{ key: 'lag', labelKey: 'adminConsole.series.lag', color: 'red', value: (s) => s.kafkaLagTotal }]}
        />
      </I18nProvider>,
    );
    expect(screen.getByText('Chưa đọc được trạng thái hệ thống')).toBeTruthy();
  });
});

describe('session refresh follow-up', () => {
  const mockFetch = vi.fn();
  beforeEach(() => {
    mockFetch.mockReset();
    vi.stubGlobal('fetch', mockFetch);
    sessionStorage.clear();
  });
  afterEach(() => vi.unstubAllGlobals());

  it('a silent refresh updates the auth store with the new roles (nav follows without reload)', async () => {
    useAuthStore.setState({ isAuthenticated: true, user: { email: 'r@corp.vn', roles: ['candidate'] } });
    const seen = vi.fn();
    const off = onSessionRefreshed(seen);
    mockFetch.mockResolvedValueOnce(
      new Response(JSON.stringify({ user: { id: 'u', email: 'r@corp.vn', roles: ['candidate', 'recruiter'] } })),
    );
    await refreshSession();
    off();
    expect(seen).toHaveBeenCalledTimes(1);
    expect(useAuthStore.getState().user?.roles).toEqual(['candidate', 'recruiter']);
  });

  it('a revoked session whose refresh fails sends the user to login with a notice', async () => {
    const locationMock = { href: '', pathname: '/admin/monitor' };
    vi.stubGlobal('window', { location: locationMock, sessionStorage: globalThis.sessionStorage });
    mockFetch
      .mockResolvedValueOnce(new Response(JSON.stringify({ message: 'Session revoked' }), { status: 401 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ message: 'Invalid refresh token' }), { status: 401 }));
    await apiFetch('/admin/ops/status');
    expect(sessionStorage.getItem(LOGIN_NOTICE_KEY)).toBe('session_revoked');
    expect(locationMock.href).toBe('/login');
  });
});
