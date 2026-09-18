import { create } from 'zustand';
import { apiFetch } from '@/lib/api-client';
import { useWsStore } from '@/stores/ws-store';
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
  /** Best-known progress 0–100 from the WS pipeline (not cosmetic). */
  progress: number;

  matchByJdText: (fileId: string, jdText: string, lang?: string) => Promise<void>;
  matchAgainstCampaign: (fileId: string, lang?: string) => Promise<void>;
  fetchMatchResult: (fileId: string) => Promise<void>;
  clearMatch: () => void;
}

export const useJdMatchStore = create<JdMatchStore>((set, get) => ({
  matchResult: null,
  isLoading: false,
  error: null,
  mode: null,
  progress: 0,

  matchByJdText: async (fileId: string, jdText: string, lang?: string) => {
    set({ isLoading: true, error: null, mode: 'by_jd_text', progress: 5 });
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

      await awaitResultOrPoll(fileId, set);
    } catch (error) {
      const message =
        error instanceof Error ? error.message : 'Match analysis failed';
      set({ error: message, isLoading: false, progress: 0 });
    }
  },

  matchAgainstCampaign: async (fileId: string, lang?: string) => {
    set({ isLoading: true, error: null, mode: 'by_jd_text', progress: 5 });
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

      await awaitResultOrPoll(fileId, set);
    } catch (error) {
      const message =
        error instanceof Error ? error.message : 'Match analysis failed';
      set({ error: message, isLoading: false, progress: 0 });
    }
  },

  fetchMatchResult: async (fileId: string) => {
    set({ isLoading: true, error: null, progress: 0 });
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
        set({ matchResult: null, isLoading: false, progress: 0 });
      } else {
        set({ matchResult: data as JdMatchResult, isLoading: false, progress: 100 });
      }
    } catch (error) {
      const message =
        error instanceof Error ? error.message : 'Failed to load match result';
      set({ error: message, isLoading: false, progress: 0 });
    }
  },

  clearMatch: () => set({ matchResult: null, error: null, mode: null, progress: 0 }),
}));

/**
 * Race WebSocket progress events against a polled fallback.
 *
 * Strategy:
 * - If a `cv.analysis.progress` event with status=completed arrives for this
 *   file, fetch the result immediately (no polling needed).
 * - Otherwise, fall back to polling every 1.5s for up to ~60s. This protects
 *   the user if the WS connection drops or the server fails to emit the
 *   completion event (e.g. consumer crash mid-pipeline).
 * - Both paths call fetchMatchResult, so only one of them wins by setting
 *   matchResult/isLoading in the store; the loser observes isLoading is
 *   already false and exits.
 */
async function awaitResultOrPoll(
  fileId: string,
  set: (partial: Partial<JdMatchStore>) => void,
): Promise<void> {
  let done = false;

  // 1. WebSocket listener for this file.
  const wsOff = useWsStore.getState().onCvAnalysisProgress((p) => {
    if (p.fileId !== fileId) return;
    if (done) return;
    if (p.status === 'processing') {
      set({ progress: Math.max(p.progress, 10) });
    } else if (p.status === 'completed') {
      done = true;
      wsOff();
      void fetchResultOnce(fileId, set);
    } else if (p.status === 'failed') {
      done = true;
      wsOff();
      set({
        error: p.message || 'Match analysis failed',
        isLoading: false,
        progress: 0,
      });
    }
  });

  // Ensure the shared socket is alive for the duration of this match attempt.
  const releaseSocket = useWsStore.getState().acquire();

  // 2. Polling fallback — bounded attempt count.
  const MAX_ATTEMPTS = 40;
  let attempt = 0;
  while (!done && attempt < MAX_ATTEMPTS) {
    await new Promise((r) => setTimeout(r, 1500));
    attempt += 1;
    // If WS already completed, isLoading flipped to false; bail out.
    if (!useJdMatchStore.getState().isLoading) {
      done = true;
      break;
    }
    try {
      const response = await apiFetch(`/cv/${fileId}/match`);
      if (!response.ok) continue;
      const data = await response.json();
      if (data.message && !data.overall_score) continue;
      if (done) break;
      done = true;
      wsOff();
      set({ matchResult: data as JdMatchResult, isLoading: false, error: null, progress: 100 });
      break;
    } catch {
      // Transient network error — keep polling.
    }
  }

  if (!done) {
    wsOff();
    set({
      error: 'Match analysis timed out. Please try again.',
      isLoading: false,
    });
  }

  releaseSocket();
}

/**
 * Fetch the final result after the WS signaled completion.
 * Only sets state if still in loading — protects against racing with polling.
 */
async function fetchResultOnce(
  fileId: string,
  set: (partial: Partial<JdMatchStore>) => void,
): Promise<void> {
  try {
    const response = await apiFetch(`/cv/${fileId}/match`);
    if (!response.ok) {
      throw new Error(`Failed to fetch match result (${response.status})`);
    }
    const data = await response.json();
    if (data.message && !data.overall_score) return;
    if (!useJdMatchStore.getState().isLoading) return; // Polling already won.
    set({ matchResult: data as JdMatchResult, isLoading: false, error: null, progress: 100 });
  } catch (error) {
    if (!useJdMatchStore.getState().isLoading) return;
    const message = error instanceof Error ? error.message : 'Failed to load match result';
    set({ error: message, isLoading: false });
  }
}
