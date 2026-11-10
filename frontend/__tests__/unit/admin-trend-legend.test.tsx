import { describe, it, expect, vi, beforeAll } from 'vitest';
import React from 'react';
import { render, screen, within } from '@testing-library/react';
import { I18nProvider } from '@/lib/i18n';

const trend = vi.hoisted(() => ({ data: null as unknown }));
vi.mock('@/hooks/admin/use-trend', () => ({
  useTrend: () => ({ data: trend.data, isLoading: false, isError: false, refetch: vi.fn() }),
}));

import { TrendCard } from '@/components/admin/charts/trend-card';
import { LiveChart } from '@/components/admin/charts/live-chart';
import { sampleFromStatus } from '@/stores/ops-live-store';
import { healthyStatus } from './admin-ops-fixture';

beforeAll(() => {
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({
    width: 600, height: 200, top: 0, left: 0, right: 600, bottom: 200, x: 0, y: 0, toJSON: () => ({}),
  } as DOMRect);
});

const completed = [0, 0, 0, 0, 0, 27, 0];
const buckets = completed.map((c, i) => ({
  t: `2026-11-0${i + 1}T00:00:00+07:00`, created: 30, completed: c, rate: 12.5,
}));
const series = [
  { key: 'completed', labelKey: 'adminConsole.series.completed', color: 'var(--chart-2)', kind: 'bar' as const },
  { key: 'rate', labelKey: 'adminConsole.series.ratePercent', color: 'var(--chart-1)', kind: 'line' as const, legend: 'none' as const },
];

function vi18n(node: React.ReactNode) {
  return render(<I18nProvider forcedLocale="vi">{node}</I18nProvider>);
}

describe('trend legend', () => {
  it('AC4.9: shows the total of the whole range with its caption, not the (empty) last bucket', () => {
    trend.data = { unit: 'day', buckets };
    vi18n(<TrendCard metric="sessions" range="7d" title="Phiên" series={series} />);
    const legend = screen.getByRole('list');
    expect(within(legend).getByText('27')).toBeInTheDocument();
    expect(within(legend).getByText('Tổng 7 ngày')).toBeInTheDocument();
  });

  it('AC4.9: a legend:"none" series has no number', () => {
    trend.data = { unit: 'day', buckets };
    vi18n(<TrendCard metric="sessions" range="7d" title="Phiên" series={series} />);
    const items = within(screen.getByRole('list')).getAllByRole('listitem');
    // 2 series + the caption; the second series item carries a label only.
    expect(items).toHaveLength(3);
    expect(items[0].textContent).toMatch(/27/);
    expect(items[1].textContent).not.toMatch(/\d/);
  });

  it('R2: no "Tổng" caption when every series is legend:"none"', () => {
    trend.data = { unit: 'day', buckets };
    vi18n(<TrendCard metric="sessions" range="7d" title="Tỉ lệ" series={[series[1]]} />);
    expect(screen.queryByText('Tổng 7 ngày')).toBeNull();
    expect(within(screen.getByRole('list')).getAllByRole('listitem')).toHaveLength(1);
  });

  it('R2: the total carries its raw number in data-legend-value (no locale parsing in e2e)', () => {
    trend.data = { unit: 'day', buckets: buckets.map((b) => ({ ...b, completed: 1234 })) };
    vi18n(<TrendCard metric="sessions" range="7d" title="Phiên" series={series} />);
    const el = document.querySelector('[data-legend-value]');
    expect(el?.getAttribute('data-legend-value')).toBe(String(1234 * 7));
  });

  it('AC4.9: the live chart says "Hiện tại" next to the last value', () => {
    const base = sampleFromStatus(healthyStatus());
    vi18n(
      <LiveChart
        title="Live"
        samples={[{ ...base, t: 1_000, liveActive: 1 }, { ...base, t: 16_000, liveActive: 7 }]}
        series={[{ key: 'liveActive', labelKey: 'adminConsole.infra.liveActive', color: 'var(--chart-1)', value: (s) => s.liveActive }]}
      />,
    );
    const legend = screen.getByRole('list');
    expect(within(legend).getByText('Hiện tại')).toBeInTheDocument();
    expect(within(legend).getByText('7')).toBeInTheDocument();
  });
});
