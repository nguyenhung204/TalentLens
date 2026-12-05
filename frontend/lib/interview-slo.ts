/**
 * Phase 1 staging SLO markers — structured browser events for p50 aggregation.
 *
 * Listen in DevTools:
 *   window.addEventListener('interview:slo', (e) => console.table(e.detail))
 *
 * Or scrape console lines tagged `[interview:slo]`.
 */

export const SERVER_TRAILING_SILENCE_MS = 1_500;

export type InterviewSloMetric =
  | 'endpointing'
  | 'post_to_first_tts'
  | 'junk_filtered'
  | 'redirect_soft_turn'
  | 'finish_click';

export interface EndpointingSloDetail {
  metric: 'endpointing';
  sessionId: string;
  questionId: string;
  path: 'manual' | 'post_final_grace' | 'end_turn_safety' | 'max_listen' | 'no_answer';
  /** Client grace after transcript:final (target ~600). */
  finalToPostMs: number | null;
  /** Estimated end-of-speech → POST = server 1.2s + finalToPostMs. */
  estimatedEosToPostMs: number | null;
  targetEosToPostMs: number;
  at: number;
}

export interface PostToFirstTtsSloDetail {
  metric: 'post_to_first_tts';
  sessionId: string;
  questionId: string | null;
  ms: number;
  targetMaxMs: number;
  at: number;
}

/** One Finish click and how it ended. Never carries the answer text. */
export interface FinishClickSloDetail {
  metric: 'finish_click';
  sessionId: string;
  turnId: string;
  outcome: 'submitted' | 'empty' | 'cancelled' | 'unavailable' | 'failed';
  /** final = a final arrived in time; partial = timed out, used the partial. */
  settle: 'final' | 'partial_fallback' | 'nothing' | 'not_needed';
  waitedMs: number;
  hadPartial: boolean;
  textLen: number;
  at: number;
}

export type InterviewSloDetail =
  | EndpointingSloDetail
  | PostToFirstTtsSloDetail
  | {
      metric: 'junk_filtered';
      sessionId: string;
      textPreview: string;
      at: number;
    }
  | {
      metric: 'redirect_soft_turn';
      sessionId: string;
      topic: string;
      at: number;
    }
  | FinishClickSloDetail;

export function emitInterviewSlo(detail: InterviewSloDetail): void {
  if (typeof window === 'undefined') return;
  // Structured log for staging log drains / copy-paste aggregation.
  console.info('[interview:slo]', detail);
  window.dispatchEvent(new CustomEvent('interview:slo', { detail }));
}

/** Percentile helper for offline aggregation of collected samples. */
export function percentile(sortedAsc: number[], p: number): number | null {
  if (!sortedAsc.length) return null;
  if (sortedAsc.length === 1) return sortedAsc[0];
  const rank = (Math.min(100, Math.max(0, p)) / 100) * (sortedAsc.length - 1);
  const lo = Math.floor(rank);
  const hi = Math.ceil(rank);
  if (lo === hi) return sortedAsc[lo];
  const w = rank - lo;
  return sortedAsc[lo] * (1 - w) + sortedAsc[hi] * w;
}

export function summarizeEndpointingSamples(
  samples: Array<{ estimatedEosToPostMs: number | null }>,
): { count: number; p50: number | null; p95: number | null } {
  const values = samples
    .map((s) => s.estimatedEosToPostMs)
    .filter((v): v is number => typeof v === 'number' && Number.isFinite(v))
    .sort((a, b) => a - b);
  return {
    count: values.length,
    p50: percentile(values, 50),
    p95: percentile(values, 95),
  };
}
