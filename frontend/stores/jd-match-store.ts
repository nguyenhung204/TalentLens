import { create } from 'zustand';
import { apiFetch } from '@/lib/api-client';
import type { JdMatchResult, JdMatchMode } from '@/types/jd-match';

function langQuery(lang?: string): string {
  return lang ? `?lang=${encodeURIComponent(lang)}` : '';
}

/** True when a stored match can be shown without calling the LLM again. */
export function isUsableCachedJdMatch(
  result: JdMatchResult | null | undefined,
  locale: string,
): boolean {
  if (!result?.overall_score) return false;
  const stored = result.language;
  if (!stored) return false;
  return stored === locale;
}

export interface JdMatchStore {
  matchResult: JdMatchResult | null;
  isLoading: boolean;
  error: string | null;
  mode: JdMatchMode | null;

  matchByJdText: (fileId: string, jdText: string, lang?: string) => Promise<void>;
  matchAgainstCampaign: (fileId: string, lang?: string) => Promise<void>;
  fetchMatchResult: (fileId: string) => Promise<void>;
  clearMatch: () => void;
}

export const useJdMatchStore = create<JdMatchStore>((set) => ({
  matchResult: null,
  isLoading: false,
  error: null,
  mode: null,

  matchByJdText: async (fileId: string, jdText: string, lang?: string) => {
    set({ isLoading: true, error: null, mode: 'by_jd_text' });
    try {
      const response = await apiFetch(`/cv/${fileId}/match/by-jd${langQuery(lang)}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ jdText }),
      });

      if (!response.ok) {
        const body = await response.json().catch(() => ({}));
        throw new Error(
          body.message || `Failed to trigger match (${response.status})`,
        );
      }

      await pollForResult(fileId, set);
    } catch (error) {
      const message =
        error instanceof Error ? error.message : 'Match analysis failed';
      set({ error: message, isLoading: false });
    }
  },

  matchAgainstCampaign: async (fileId: string, lang?: string) => {
    set({ isLoading: true, error: null, mode: 'by_jd_text' });
    try {
      const response = await apiFetch(
        `/cv/${fileId}/match/campaign${langQuery(lang)}`,
        { method: 'POST' },
      );

      if (!response.ok) {
        const body = await response.json().catch(() => ({}));
        throw new Error(
          body.message ||
            `Failed to trigger campaign JD match (${response.status})`,
        );
      }

      await pollForResult(fileId, set);
    } catch (error) {
      const message =
        error instanceof Error ? error.message : 'Match analysis failed';
      set({ error: message, isLoading: false });
    }
  },

  fetchMatchResult: async (fileId: string) => {
    set({ isLoading: true, error: null });
    try {
      const response = await apiFetch(`/cv/${fileId}/match`);
      if (!response.ok) {
        const body = await response.json().catch(() => ({}));
        throw new Error(
          body.message || `Failed to fetch match result (${response.status})`,
        );
      }
      const data = await response.json();
      if (data.message && !data.overall_score) {
        set({ matchResult: null, isLoading: false });
      } else {
        set({ matchResult: data as JdMatchResult, isLoading: false });
      }
    } catch (error) {
      const message =
        error instanceof Error ? error.message : 'Failed to load match result';
      set({ error: message, isLoading: false });
    }
  },

  clearMatch: () => set({ matchResult: null, error: null, mode: null }),
}));

async function pollForResult(
  fileId: string,
  set: (partial: Partial<JdMatchStore>) => void,
  attempts = 0,
): Promise<void> {
  const maxAttempts = 40;
  if (attempts >= maxAttempts) {
    set({
      error: 'Match analysis timed out. Please try again.',
      isLoading: false,
    });
    return;
  }

  await new Promise((r) => setTimeout(r, 1500));

  try {
    const response = await apiFetch(`/cv/${fileId}/match`);
    if (!response.ok) {
      await pollForResult(fileId, set, attempts + 1);
      return;
    }
    const data = await response.json();
    if (data.message && !data.overall_score) {
      await pollForResult(fileId, set, attempts + 1);
      return;
    }
    set({ matchResult: data as JdMatchResult, isLoading: false, error: null });
  } catch {
    await pollForResult(fileId, set, attempts + 1);
  }
}
