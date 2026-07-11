import { create } from 'zustand';
import { apiFetch } from '@/lib/api-client';
import type { JdMatchResult, JdMatchMode } from '@/types/jd-match';

export interface JdMatchStore {
  matchResult: JdMatchResult | null;
  isLoading: boolean;
  error: string | null;
  mode: JdMatchMode | null;

  matchByTitle: (fileId: string, targetRole: string, yearsExperience: number) => Promise<void>;
  matchByJdText: (fileId: string, jdText: string) => Promise<void>;
  fetchMatchResult: (fileId: string) => Promise<void>;
  clearMatch: () => void;
}

export const useJdMatchStore = create<JdMatchStore>((set) => ({
  matchResult: null,
  isLoading: false,
  error: null,
  mode: null,

  matchByTitle: async (fileId: string, targetRole: string, yearsExperience: number) => {
    set({ isLoading: true, error: null, mode: 'by_title' });
    try {
      const response = await apiFetch(`/cv/${fileId}/match/by-title`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ targetRole, yearsExperience }),
      });

      if (!response.ok) {
        const body = await response.json().catch(() => ({}));
        throw new Error(body.message || `Failed to trigger match (${response.status})`);
      }

      // Start polling for result
      set({ isLoading: true });
      await pollForResult(fileId, set);
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Match analysis failed';
      set({ error: message, isLoading: false });
    }
  },

  matchByJdText: async (fileId: string, jdText: string) => {
    set({ isLoading: true, error: null, mode: 'by_jd_text' });
    try {
      const response = await apiFetch(`/cv/${fileId}/match/by-jd`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ jdText }),
      });

      if (!response.ok) {
        const body = await response.json().catch(() => ({}));
        throw new Error(body.message || `Failed to trigger match (${response.status})`);
      }

      // Start polling for result
      set({ isLoading: true });
      await pollForResult(fileId, set);
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Match analysis failed';
      set({ error: message, isLoading: false });
    }
  },

  fetchMatchResult: async (fileId: string) => {
    set({ isLoading: true, error: null });
    try {
      const response = await apiFetch(`/cv/${fileId}/match`);
      if (!response.ok) {
        const body = await response.json().catch(() => ({}));
        throw new Error(body.message || `Failed to fetch match result (${response.status})`);
      }
      const data = await response.json();
      if (data.message && !data.overall_score) {
        set({ matchResult: null, isLoading: false });
      } else {
        set({ matchResult: data as JdMatchResult, isLoading: false });
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Failed to fetch result';
      set({ error: message, isLoading: false });
    }
  },

  clearMatch: () => {
    set({ matchResult: null, isLoading: false, error: null, mode: null });
  },
}));

async function pollForResult(
  fileId: string,
  set: (state: Partial<JdMatchStore>) => void,
): Promise<void> {
  const maxAttempts = 30;
  let attempts = 0;

  return new Promise<void>((resolve) => {
    const interval = setInterval(async () => {
      attempts++;
      try {
        const response = await apiFetch(`/cv/${fileId}/match`);
        if (response.ok) {
          const data = await response.json();
          if (data.overall_score !== undefined) {
            clearInterval(interval);
            set({ matchResult: data as JdMatchResult, isLoading: false });
            resolve();
            return;
          }
        }
      } catch {
        // Continue polling
      }

      if (attempts >= maxAttempts) {
        clearInterval(interval);
        set({ error: 'Analysis timed out. Please try again.', isLoading: false });
        resolve();
      }
    }, 2000);
  });
}
