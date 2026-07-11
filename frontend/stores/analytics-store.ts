import { create } from 'zustand';
import { apiFetch } from '@/lib/api-client';
import type { AnalyticsMetrics } from '@/types/analytics';

function getDefaultPeriodStart(): string {
  const date = new Date();
  date.setDate(date.getDate() - 30);
  return date.toISOString().split('T')[0];
}

function getDefaultPeriodEnd(): string {
  return new Date().toISOString().split('T')[0];
}

export interface AnalyticsStore {
  metrics: AnalyticsMetrics | null;
  isLoading: boolean;
  error: string | null;
  filters: { periodStart: string; periodEnd: string; granularity: 'daily' | 'weekly' | 'monthly' };

  fetchAnalytics: () => Promise<void>;
  setFilters: (filters: Partial<AnalyticsStore['filters']>) => void;
}

export const useAnalyticsStore = create<AnalyticsStore>((set, get) => ({
  metrics: null,
  isLoading: false,
  error: null,
  filters: {
    periodStart: getDefaultPeriodStart(),
    periodEnd: getDefaultPeriodEnd(),
    granularity: 'daily',
  },

  fetchAnalytics: async () => {
    set({ isLoading: true, error: null });
    try {
      const { periodStart, periodEnd, granularity } = get().filters;
      const params = new URLSearchParams({ periodStart, periodEnd, granularity });
      const response = await apiFetch(`/analytics?${params.toString()}`);

      if (!response.ok) {
        const body = await response.json().catch(() => ({}));
        throw new Error(body.message || `Failed to fetch analytics (${response.status})`);
      }

      const metrics: AnalyticsMetrics = await response.json();
      set({ metrics, isLoading: false });
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Failed to fetch analytics';
      set({ error: message, isLoading: false });
    }
  },

  setFilters: (filters) => {
    set((state) => ({
      filters: { ...state.filters, ...filters },
    }));
    get().fetchAnalytics();
  },
}));
