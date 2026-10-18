import { create } from 'zustand';
import { apiFetch } from '@/lib/api-client';
import type { AnalyticsMetrics } from '@/types/analytics';
import { translate } from '@/lib/i18n';
import type { Locale } from '@/types/i18n';

/** yyyy-mm-dd in the viewer's local time zone (not UTC: avoids "yesterday" before 7am in VN). */
function localDay(date: Date): string {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function getDefaultPeriodStart(): string {
  const date = new Date();
  date.setDate(date.getDate() - 30);
  return localDay(date);
}

function getDefaultPeriodEnd(): string {
  return localDay(new Date());
}

/** Local-day bounds → ISO instants; the end bound covers the whole last day. */
function dayRangeToIso(periodStart: string, periodEnd: string): { from: string; to: string } {
  const from = new Date(`${periodStart}T00:00:00`);
  const to = new Date(`${periodEnd}T23:59:59.999`);
  return { from: from.toISOString(), to: to.toISOString() };
}

function currentLocale(): Locale {
  if (typeof document !== 'undefined' && document.documentElement.lang === 'en') return 'en';
  return 'vi';
}

export interface AnalyticsFilters {
  periodStart: string;
  periodEnd: string;
}

export interface AnalyticsStore {
  metrics: AnalyticsMetrics | null;
  isLoading: boolean;
  error: string | null;
  filters: AnalyticsFilters;

  fetchAnalytics: () => Promise<void>;
  setFilters: (filters: Partial<AnalyticsFilters>) => void;
}

/** True when both bounds are set and start is not after end. */
export function isValidRange({ periodStart, periodEnd }: AnalyticsFilters): boolean {
  return Boolean(periodStart && periodEnd && periodStart <= periodEnd);
}

export const useAnalyticsStore = create<AnalyticsStore>((set, get) => ({
  metrics: null,
  isLoading: false,
  error: null,
  filters: {
    periodStart: getDefaultPeriodStart(),
    periodEnd: getDefaultPeriodEnd(),
  },

  fetchAnalytics: async () => {
    const { filters } = get();
    // An inverted range is reported inline by the page; never send it.
    if (!isValidRange(filters)) return;
    set({ isLoading: true, error: null });
    try {
      const { from, to } = dayRangeToIso(filters.periodStart, filters.periodEnd);
      // The API still requires a granularity; the result is one aggregate.
      const params = new URLSearchParams({ periodStart: from, periodEnd: to, granularity: 'daily' });
      const response = await apiFetch(`/analytics?${params.toString()}`);

      if (!response.ok) {
        throw new Error(
          translate(currentLocale(), 'admin.analytics.loadErrorStatus', { status: response.status }),
        );
      }

      const metrics: AnalyticsMetrics = await response.json();
      set({ metrics, isLoading: false });
    } catch (error) {
      const message =
        error instanceof Error && error.message
          ? error.message
          : translate(currentLocale(), 'admin.analytics.loadError');
      set({ error: message, isLoading: false });
    }
  },

  setFilters: (filters) => {
    set((state) => ({
      filters: { ...state.filters, ...filters },
    }));
    void get().fetchAnalytics();
  },
}));
