/**
 * Pure transcript helpers for the live interview turn loop.
 *
 * Extracted from use-interview-session so the endpointing/commit logic can be
 * unit-tested and reasoned about in isolation (Single Responsibility). These
 * functions are side-effect free.
 */

const MIC_CHECK_RE =
  /^(hello|hi|hey|test|ok|okay|can you hear( me)?|are you there|what|alo|hello\s*alo)[\s?.!,]*$/i;

/** Post-TTS / polite filler that must not commit as an answer. */
const THANKS_RE = /^(thank you|thanks)[\s!.]*$/i;

// Defense-in-depth: consecutive unigram/bigram spam (mirrors STT N=3).
function hasConsecutiveRepeatSpam(text: string, maxRepeat = 3): boolean {
  const words = text
    .toLowerCase()
    .match(/[\p{L}\p{N}]+/gu);
  if (!words || words.length < maxRepeat) return false;
  for (const n of [1, 2] as const) {
    const need = n * maxRepeat;
    if (words.length < need) continue;
    for (let i = 0; i <= words.length - need; i++) {
      const unit = words.slice(i, i + n).join(' ');
      let ok = true;
      for (let k = 1; k < maxRepeat; k++) {
        const next = words.slice(i + k * n, i + (k + 1) * n).join(' ');
        if (next !== unit) {
          ok = false;
          break;
        }
      }
      if (ok) return true;
    }
  }
  return false;
}

/**
 * Vietnamese YouTube-outro hallucinations Whisper invents on silence / noise
 * (a real session posted "...nhớ đăng ký kênh để nhận thêm nhiều video mới nhé"
 * as the answer). Partial copy of ai-service
 * `src/audio/transcription/hallucination_phrases.py` HALLUCINATION_PHRASES_VI
 * (the authoritative list, owned by the STT job): keep stems distinctive, never
 * a phrase a candidate plausibly says inside a real answer.
 */
const OUTRO_STEMS: readonly string[] = [
  'đăng ký kênh',
  'nhận thêm nhiều video',
  'like và subscribe',
  'subscribe cho kênh',
  'không bỏ lỡ những video',
];

/** True for filler / hallucinated / mic-check phrases that must not commit. */
export function isJunkTranscript(text: string): boolean {
  const trimmed = text.trim();
  if (!trimmed) return true;
  if (MIC_CHECK_RE.test(trimmed)) return true;
  if (THANKS_RE.test(trimmed)) return true;
  if (
    /^(thanks for watching|bye bye|subscribe|i'?m gonna go( to the bathroom)?|alo(\s+alo)*)[\s!.]*$/i.test(
      trimmed,
    )
  ) {
    return true;
  }
  // Whisper initial_prompt echo (EN/VI stems + older stems).
  const folded = trimmed.toLowerCase();
  if (
    folded.includes('the candidate is answering') ||
    folded.includes('ứng viên đang trả lời') ||
    folded.includes('professional it interview') ||
    folded.includes('buổi phỏng vấn it chuyên nghiệp') ||
    // Legacy stems: "IT interview. Technical terms:" / "Phỏng vấn IT. …"
    /^(it interview\.?|phỏng vấn it\.?)(\s|$)/i.test(trimmed) ||
    /^(it interview\.?\s*)+$/i.test(trimmed) ||
    /^(it interview\.?\s*)*(technical terms:?\.?\s*)+$/i.test(trimmed) ||
    /^(phỏng vấn it\.?\s*)*(thuật ngữ kỹ thuật:?\.?\s*)+$/i.test(trimmed) ||
    /^keywords:\s*.+$/i.test(trimmed) ||
    folded.includes('thank you for your support') ||
    folded.includes('thanks for your support') ||
    folded.includes('thanks for watching') ||
    folded.includes('thank you for watching') ||
    OUTRO_STEMS.some((stem) => folded.includes(stem)) ||
    folded.includes('night night') ||
    folded.includes('richard sherman')
  ) {
    return true;
  }
  if (hasConsecutiveRepeatSpam(trimmed)) return true;
  // Repeated single-token spam: "What? What? What?" / "Hey, hey."
  const words = trimmed.split(/\s+/).filter(Boolean);
  if (words.length >= 2) {
    const stems = words.map((w) => w.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ''));
    if (stems.every((s) => s && s === stems[0])) return true;
  }
  return false;
}

const ACRONYM_TOKEN_RE = /^[A-Za-z]{2,6}[+#]?$/;

/** Short tech acronyms (SQL, EPR) — aligned with gateway transcript-final-gate. */
function isAcronymOnlyAnswer(words: string[]): boolean {
  return (
    words.length >= 1 &&
    words.length <= 3 &&
    words.every((w) => ACRONYM_TOKEN_RE.test(w.replace(/[.,!?]+$/, '')))
  );
}

/** A real answer worth committing: enough words/length and not junk. */
export function isSubstantiveAnswer(text: string): boolean {
  const trimmed = text.trim();
  if (isJunkTranscript(trimmed)) return false;
  const words = trimmed.split(/\s+/).filter(Boolean);
  if (isAcronymOnlyAnswer(words)) return true;
  // Require 6+ words, or a longer char floor (no short punctuated early commit).
  return words.length >= 6 || trimmed.length >= 50;
}

/** Append `segment` to `buffer`, de-duplicating overlap at the seam. */
export function mergeAnswerSegments(buffer: string, segment: string): string {
  const prev = buffer.trim();
  const next = segment.trim();
  if (!next) return prev;
  if (!prev) return next;
  if (prev === next || prev.endsWith(next)) return prev;
  if (next.startsWith(prev)) return next;
  return `${prev} ${next}`;
}

/** Merge the committed buffer with the latest partial for display/commit. */
export function buildCommitText(buffer: string, partial: string): string {
  return mergeAnswerSegments(buffer, partial).trim();
}
