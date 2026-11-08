import { describe, it, expect, vi, beforeEach } from 'vitest';
import React from 'react';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { I18nProvider } from '@/lib/i18n';
import { perMinute, validateRateLimit } from '@/features/admin/rate-limit-validation';

const listRateLimits = vi.fn();
const updateRateLimit = vi.fn();
const getRetentionStatus = vi.fn();
vi.mock('@/features/admin/config-api', () => ({
  listRateLimits: () => listRateLimits(),
  updateRateLimit: (id: string, patch: unknown) => updateRateLimit(id, patch),
  getRetentionStatus: () => getRetentionStatus(),
}));
vi.mock('@/components/toast-stack', () => ({ showToast: vi.fn() }));

import RateLimitsPage from '@/app/(authenticated)/admin/config/rate-limits/page';
import RetentionPage from '@/app/(authenticated)/admin/config/retention/page';

const CATCH_ALL = {
  id: '00000000-0000-4000-8000-0000000000aa',
  endpointPattern: '/*',
  httpMethod: null,
  maxRequests: 600,
  windowSeconds: 60,
  exempt: false,
  isCatchAll: true,
};
const CV = {
  ...CATCH_ALL,
  id: '00000000-0000-4000-8000-0000000000bb',
  endpointPattern: '/cv/upload-url',
  httpMethod: 'POST',
  maxRequests: 30,
  isCatchAll: false,
};

function renderWith(node: React.ReactNode) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <I18nProvider forcedLocale="vi">{node}</I18nProvider>
    </QueryClientProvider>,
  );
}

describe('rate limit validation (same bounds as the server)', () => {
  it('blocks a catch-all slower than 1 request per second and exempting it', () => {
    expect(validateRateLimit({ maxRequests: 30, windowSeconds: 60, exempt: false }, true)).toBe('catchAllSlow');
    expect(validateRateLimit({ maxRequests: 600, windowSeconds: 60, exempt: true }, true)).toBe('catchAllExempt');
    expect(validateRateLimit({ maxRequests: 30, windowSeconds: 60, exempt: true }, false)).toBeNull();
  });

  it('checks integer bounds', () => {
    expect(validateRateLimit({ maxRequests: 0, windowSeconds: 60, exempt: false }, false)).toBe('maxRequests');
    expect(validateRateLimit({ maxRequests: 1.5, windowSeconds: 60, exempt: false }, false)).toBe('maxRequests');
    expect(validateRateLimit({ maxRequests: 5, windowSeconds: 86_401, exempt: false }, false)).toBe('windowSeconds');
    expect(validateRateLimit({ maxRequests: 1200, windowSeconds: 60, exempt: false }, true)).toBeNull();
  });

  it('computes requests per minute without NaN', () => {
    expect(perMinute(600, 60)).toBe(600);
    expect(perMinute(10, 3600)).toBe(0.2);
    expect(perMinute(5, 0)).toBeNull();
  });
});

describe('Rate limits page (AC6.1, AC6.3)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    listRateLimits.mockResolvedValue({
      items: [CATCH_ALL, CV],
      reloadIntervalSeconds: 60,
      builtInExempt: ['/auth/login', '/admin/rate-limits*'],
    });
  });

  it('shows the 60-second note, the per-minute rate and the built-in exemptions', async () => {
    renderWith(<RateLimitsPage />);
    expect(await screen.findByText(/áp dụng trong ≤ 60 giây/)).toBeTruthy();
    const row = screen.getByTestId('rate-limit-/*');
    expect(within(row).getByText('≈ 600 lần/phút')).toBeTruthy();
    expect(screen.getByText('/auth/login')).toBeTruthy();
    expect(screen.getByText('/admin/rate-limits*')).toBeTruthy();
    expect(document.body.textContent).not.toMatch(/NaN|Infinity/);
  });

  it('blocks 30/60 on the catch-all in the browser', async () => {
    renderWith(<RateLimitsPage />);
    const row = await screen.findByTestId('rate-limit-/*');
    fireEvent.change(within(row).getByLabelText('Số request * /*'), { target: { value: '30' } });
    expect(within(row).getByRole('alert').textContent).toBe('Mức mặc định phải cho ít nhất 1 request/giây');
    expect((within(row).getByRole('button', { name: 'Lưu' }) as HTMLButtonElement).disabled).toBe(true);
    expect(updateRateLimit).not.toHaveBeenCalled();
  });

  it('saves 1200/60 and refetches the list', async () => {
    updateRateLimit.mockResolvedValue({ ...CATCH_ALL, maxRequests: 1200 });
    renderWith(<RateLimitsPage />);
    const row = await screen.findByTestId('rate-limit-/*');
    fireEvent.change(within(row).getByLabelText('Số request * /*'), { target: { value: '1200' } });
    expect(within(row).getByText('≈ 1200 lần/phút')).toBeTruthy();
    fireEvent.click(within(row).getByRole('button', { name: 'Lưu' }));
    await waitFor(() =>
      expect(updateRateLimit).toHaveBeenCalledWith(CATCH_ALL.id, { maxRequests: 1200, windowSeconds: 60, exempt: false }),
    );
    await waitFor(() => expect(listRateLimits).toHaveBeenCalledTimes(2));
  });
});

describe('Retention page (AC6.4)', () => {
  beforeEach(() => vi.clearAllMocks());

  const policy = { enabled: true, defaultDays: 30, batchSize: 100, maxBatchesPerRun: 100, intervalHours: 24 };

  it('shows the env policy and "never run"', async () => {
    getRetentionStatus.mockResolvedValue({
      policy,
      lastRun: null,
      nextRunEstimate: null,
      expiredBacklog: 0,
      expiredBacklogCapped: false,
    });
    renderWith(<RetentionPage />);
    expect(await screen.findByText('30 ngày')).toBeTruthy();
    expect(screen.getByText('Chưa chạy lần nào')).toBeTruthy();
  });

  it('shows the last failed run with its error and a capped backlog', async () => {
    getRetentionStatus.mockResolvedValue({
      policy,
      lastRun: {
        status: 'failed',
        host: 'gw-1',
        startedAt: '2026-11-08T01:00:00.000Z',
        finishedAt: '2026-11-08T01:01:00.000Z',
        summary: {},
        error: 'minio down',
      },
      nextRunEstimate: '2026-11-09T01:01:00.000Z',
      expiredBacklog: 10000,
      expiredBacklogCapped: true,
    });
    renderWith(<RetentionPage />);
    expect(await screen.findByText('minio down')).toBeTruthy();
    expect(screen.getByText('> 10000')).toBeTruthy();
    expect(screen.getByText('Lỗi', { selector: 'span, div' })).toBeTruthy();
  });

  it('keeps the page when the API fails', async () => {
    getRetentionStatus.mockRejectedValue(new Error('Không tải được trạng thái lưu trữ'));
    renderWith(<RetentionPage />);
    expect(await screen.findByRole('alert')).toBeTruthy();
    expect(screen.getByText('Lưu trữ dữ liệu')).toBeTruthy();
  });
});
