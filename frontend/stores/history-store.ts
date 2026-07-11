import { create } from 'zustand';
import { apiFetch } from '@/lib/api-client';
import type {
  InterviewSessionSummary,
  InterviewSessionDetail,
  PaginatedResponse,
} from '@/types/history';

export interface HistoryStore {
  sessions: InterviewSessionSummary[];
  currentDetail: InterviewSessionDetail | null;
  pagination: { page: number; pageSize: number; total: number; totalPages: number };
  isLoading: boolean;
  error: string | null;

  fetchHistory: (page?: number, pageSize?: number) => Promise<void>;
  fetchSessionDetail: (sessionId: string) => Promise<void>;
}

export const useHistoryStore = create<HistoryStore>((set) => ({
  sessions: [],
  currentDetail: null,
  pagination: { page: 1, pageSize: 10, total: 0, totalPages: 0 },
  isLoading: false,
  error: null,

  fetchHistory: async (page = 1, pageSize = 10) => {
    set({ isLoading: true, error: null });
    try {
      const response = await apiFetch(`/history?page=${page}&pageSize=${pageSize}`);

      if (!response.ok) {
        const body = await response.json().catch(() => ({}));
        throw new Error(body.message || `Failed to fetch history (${response.status})`);
      }

      const data: PaginatedResponse<InterviewSessionSummary> = await response.json();
      set({
        sessions: data.items,
        pagination: {
          page: data.page,
          pageSize: data.pageSize,
          total: data.total,
          totalPages: data.totalPages,
        },
        isLoading: false,
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Failed to fetch history';
      set({ error: message, isLoading: false });
    }
  },

  fetchSessionDetail: async (sessionId: string) => {
    set({ isLoading: true, error: null });
    try {
      const response = await apiFetch(`/history/${sessionId}`);

      if (!response.ok) {
        const body = await response.json().catch(() => ({}));
        throw new Error(body.message || `Failed to fetch session detail (${response.status})`);
      }

      const currentDetail: InterviewSessionDetail = await response.json();
      set({ currentDetail, isLoading: false });
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Failed to fetch session detail';
      set({ error: message, isLoading: false });
    }
  },
}));
