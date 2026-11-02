/**
 * Transcript decisions for audio.assembled: offline-vs-live preference and
 * the STT confidence payload (contract P5) stored at interview_qa.feedback.stt.
 */

function tokens(text: string): string[] {
  return text
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s]+/gu, ' ')
    .split(/\s+/)
    .filter((t) => t.length > 1);
}

/**
 * Offline text that is a video-outro / CTA hallucination, never an answer.
 * Mirrors ai-service offline_transcription.should_prefer_offline.
 */
const OFFLINE_CTA_RE =
  /\b(?:subscribe|video|like\s*(?:and|&)\s*share)\b|cảm ơn các bạn đã xem|đăng ký kênh/iu;

/**
 * Prefer full-WAV offline when non-empty and at least as informative as live.
 * Guards (ported from the Python write-back): reject CTA hallucinations, and
 * reject an offline text that shares no token with a ≥3-token live answer
 * (it transcribed something else, e.g. noise).
 */
export function shouldPreferOffline(live: string, offline: string): boolean {
  const o = (offline || '').trim();
  if (!o || OFFLINE_CTA_RE.test(o)) return false;
  const l = (live || '').trim();
  if (!l) return true;
  const offlineTokens = tokens(o);
  const liveTokens = tokens(l);
  const liveSet = new Set(liveTokens);
  const shared = offlineTokens.some((t) => liveSet.has(t));
  if (liveTokens.length >= 3 && !shared) return false;
  const ot = offlineTokens.length;
  const lt = liveTokens.length;
  if (ot >= lt) return true;
  return ot >= Math.max(3, Math.floor(lt * 0.6));
}

/**
 * Offline text for the latest soft turn of a multi-turn answer (one line per
 * turn). The stored WAV may be the cumulative recording, so when the offline
 * text already covers the earlier turns it stands alone; otherwise the earlier
 * turns are kept in front of it.
 */
export function mergeOfflineIntoTurns(live: string, offline: string): string {
  const cut = live.lastIndexOf('\n');
  if (cut < 0) return offline;
  const earlier = live.slice(0, cut);
  const offlineSet = new Set(tokens(offline));
  const earlierTokens = tokens(earlier);
  const covered = earlierTokens.filter((t) => offlineSet.has(t)).length;
  if (earlierTokens.length === 0 || covered >= earlierTokens.length * 0.7) {
    return offline;
  }
  return `${earlier}\n${offline}`;
}

/** STT confidence summary stored at interview_qa.feedback.stt (contract P5). */
export interface SttFeedback {
  avgLogprob: number | null;
  lowConfidence: boolean;
  clipRatio: number | null;
  clipped: boolean;
  hallucinationDropped: number;
  segments: Array<{
    startMs: number;
    endMs: number;
    text: string;
    avgLogprob: number | null;
    lowConfidence: boolean;
  }>;
  source: string;
  /** Session STT hotwords; reused by the rich-media offline re-STT. */
  hotwords?: string[];
}

const MAX_STT_SEGMENTS = 60;
const MAX_STT_HOTWORDS = 12;
const MAX_STT_HOTWORD_LEN = 40;

function sanitizeHotwords(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .filter((word): word is string => typeof word === 'string')
    .map((word) => word.trim().slice(0, MAX_STT_HOTWORD_LEN))
    .filter(Boolean)
    .slice(0, MAX_STT_HOTWORDS);
}

export function finiteOrNull(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

/** Build P5 feedback from the event's `stt` + clip fields (null if neither). */
export function buildSttFeedback(
  stt: Record<string, unknown> | undefined,
  clipRatio: number | null,
  clipped: boolean,
): SttFeedback | null {
  if (!stt && clipRatio === null) return null;
  const rawSegments = Array.isArray(stt?.segments) ? stt.segments : [];
  const segments = rawSegments
    .filter(
      (seg): seg is Record<string, unknown> =>
        !!seg && typeof seg === 'object' && !Array.isArray(seg),
    )
    .slice(0, MAX_STT_SEGMENTS)
    .map((seg) => ({
      startMs: Math.max(0, Math.round(finiteOrNull(seg.startMs) ?? 0)),
      endMs: Math.max(0, Math.round(finiteOrNull(seg.endMs) ?? 0)),
      text: typeof seg.text === 'string' ? seg.text.slice(0, 2000) : '',
      avgLogprob: finiteOrNull(seg.avgLogprob),
      lowConfidence: seg.lowConfidence === true,
    }));
  const hotwords = sanitizeHotwords(stt?.hotwords);
  return {
    ...(hotwords.length ? { hotwords } : {}),
    avgLogprob: finiteOrNull(stt?.avgLogprob),
    // Hard clipping also makes the transcript unreliable for the reviewer.
    lowConfidence: stt?.lowConfidence === true || clipped,
    clipRatio,
    clipped,
    hallucinationDropped: Math.max(
      0,
      Math.round(finiteOrNull(stt?.hallucinationDropped) ?? 0),
    ),
    segments,
    source: typeof stt?.source === 'string' ? stt.source : 'live',
  };
}
