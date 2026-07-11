import { create } from 'zustand';
import { apiFetch } from '@/lib/api-client';
import type { CvAnalysisResult } from '@/types/cv-analysis';

export interface CvAnalysisStore {
  analysisResult: CvAnalysisResult | null;
  isLoading: boolean;
  error: string | null;
  fetchAnalysis: (fileId: string, lang?: string) => Promise<void>;
  triggerAnalysis: (fileId: string, jdId?: string) => Promise<void>;
  clearAnalysis: () => void;
}

export const useCvAnalysisStore = create<CvAnalysisStore>((set) => ({
  analysisResult: null,
  isLoading: false,
  error: null,

  fetchAnalysis: async (fileId: string, lang?: string) => {
    set({ isLoading: true, error: null });
    try {
      const query = lang ? `?lang=${lang}` : '';
      const response = await apiFetch(`/cv/${fileId}/analysis${query}`);
      if (!response.ok) {
        const body = await response.json().catch(() => ({}));
        throw new Error(body.message || `Failed to fetch analysis (${response.status})`);
      }
      const analysisResult: CvAnalysisResult = await response.json();
      set({ analysisResult, isLoading: false });
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Failed to fetch analysis';
      set({ error: message, isLoading: false });
    }
  },

  triggerAnalysis: async (fileId: string, jdId?: string) => {
    set({ isLoading: true, error: null });
    try {
      const body = jdId ? JSON.stringify({ jdId }) : undefined;
      const headers: Record<string, string> = {};
      if (jdId) {
        headers['Content-Type'] = 'application/json';
      }
      const response = await apiFetch(`/cv/${fileId}/analyze`, {
        method: 'POST',
        headers,
        body,
      });
      if (!response.ok) {
        const respBody = await response.json().catch(() => ({}));
        throw new Error(respBody.message || `Failed to trigger analysis (${response.status})`);
      }
      set({ isLoading: false });
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Failed to trigger analysis';
      set({ error: message, isLoading: false });
    }
  },

  clearAnalysis: () => {
    set({ analysisResult: null, isLoading: false, error: null });
  },
}));
