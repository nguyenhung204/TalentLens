import { describe, it, expect, vi, beforeAll } from 'vitest';
import React from 'react';
import { render, screen, fireEvent, within } from '@testing-library/react';
import { I18nProvider } from '@/lib/i18n';
import { ChartFrame } from '@/components/admin/charts/chart-frame';
import { TrendChart } from '@/components/admin/charts/trend-chart';
import { LiveChart } from '@/components/admin/charts/live-chart';
import {
  formatBucketFull,
  formatBucketTick,
  formatNumber,
  formatRatio,
  isAllEmpty,
} from '@/components/admin/charts/format';
import { sampleFromStatus } from '@/stores/ops-live-store';
import { healthyStatus } from './admin-ops-fixture';

beforeAll(() => {
  // recharts' ResponsiveContainer observes its parent; jsdom has no ResizeObserver.
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  // ...and measures it with getBoundingClientRect, which is all zeros in jsdom.
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({
    width: 600, height: 200, top: 0, left: 0, right: 600, bottom: 200, x: 0, y: 0, toJSON: () => ({}),
  } as DOMRect);
});

function vi18n(node: React.ReactNode) {
  return render(<I18nProvider forcedLocale="vi">{node}</I18nProvider>);
}

const zeroBuckets = Array.from({ length: 7 }, (_, i) => ({
  t: `2026-11-0${i + 2}T00:00:00+07:00`,
  created: 0,
  completed: 0,
}));

const series = [
  { key: 'created', labelKey: 'adminConsole.series.created', color: 'var(--chart-1)', kind: 'bar' as const },
  { key: 'completed', labelKey: 'adminConsole.series.completed', color: 'var(--chart-2)', kind: 'line' as const },
];

describe('chart format helpers', () => {
  it('labels buckets from the local wall-clock string, not re-zoned', () => {
    expect(formatBucketTick('2026-11-08T00:00:00+07:00', 'day')).toBe('08/11');
    expect(formatBucketTick('2026-11-08T13:00:00+07:00', 'hour')).toBe('13:00');
    expect(formatBucketFull('2026-11-08T13:00:00+07:00', 'hour')).toBe('08/11/2026 13:00 (GMT+7)');
  });

  it('never renders NaN or Infinity', () => {
    expect(formatNumber(NaN, 'vi')).toBe('-');
    expect(formatNumber(Infinity, 'vi')).toBe('-');
    expect(formatNumber(null, 'vi')).toBe('-');
    expect(formatRatio(3, 0)).toBe('-');
    expect(formatRatio(1, 4)).toBe('25%');
  });

  it('detects an all-zero range', () => {
    expect(isAllEmpty(zeroBuckets, ['created', 'completed'])).toBe(true);
    expect(isAllEmpty([{ t: 'x', created: 1 }], ['created'])).toBe(false);
  });
});

describe('ChartFrame states', () => {
  it('error: message + retry button that calls back', () => {
    const onRetry = vi.fn();
    vi18n(<ChartFrame title="T" state="error" onRetry={onRetry} />);
    expect(screen.getByText('Không tải được dữ liệu')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Thử lại' }));
    expect(onRetry).toHaveBeenCalledTimes(1);
  });

  it('loading shows a skeleton, not the chart', () => {
    const { container } = vi18n(
      <ChartFrame title="T" state="loading">
        <p>chart</p>
      </ChartFrame>,
    );
    expect(screen.queryByText('chart')).toBeNull();
    expect(container.querySelector('[data-chart-state="loading"]')).not.toBeNull();
  });
});

describe('TrendChart (AC3.3)', () => {
  it('an all-zero range keeps the axes and shows the empty overlay', () => {
    const { container } = vi18n(
      <ChartFrame title="Phiên" state="empty">
        <TrendChart data={zeroBuckets} series={series} unit="day" />
      </ChartFrame>,
    );
    expect(screen.getByText('Không có dữ liệu trong khoảng này')).toBeInTheDocument();
    expect(container.querySelector('.recharts-cartesian-axis')).not.toBeNull();
    expect(container.innerHTML).not.toMatch(/NaN|Infinity/);
  });

  it('legend names every series with its latest value', () => {
    vi18n(
      <TrendChart
        data={[{ t: '2026-11-08T00:00:00+07:00', created: 4, completed: null }]}
        series={series}
        unit="day"
      />,
    );
    const legend = screen.getByRole('list');
    expect(within(legend).getByText('Tạo mới')).toBeInTheDocument();
    expect(within(legend).getByText('Hoàn thành')).toBeInTheDocument();
    expect(within(legend).getByText('4')).toBeInTheDocument();
    expect(within(legend).getByText('-')).toBeInTheDocument();
  });
});

describe('LiveChart (AC3.3)', () => {
  it('with one sample shows "collecting" and no NaN', () => {
    const { container } = vi18n(
      <LiveChart
        title="Live"
        samples={[sampleFromStatus(healthyStatus())]}
        series={[{ key: 'liveActive', labelKey: 'adminConsole.infra.liveActive', color: 'var(--chart-1)', value: (s) => s.liveActive }]}
      />,
    );
    expect(screen.getByText('Đang thu thập dữ liệu…')).toBeInTheDocument();
    expect(container.innerHTML).not.toMatch(/NaN|Infinity/);
  });
});
