import type { QAEntry, SessionDetail } from '@/types/report';

export type ReportLocale = 'en' | 'vi';
type Translate = (texts: string[], target: ReportLocale) => Promise<string[]>;

const VI_DIACRITICS =
  /[ăâđêôơưàáạảãằắặẳẵầấậẩẫèéẹẻẽềếệểễìíịỉĩòóọỏõồốộổỗờớợởỡùúụủũừứựửữỳýỵỷỹ]/i;
const REVIEW_FLAG = /\n?\[needs_human_review\]/gi;

/**
 * True when `text` is clearly written in the other language, so a translation
 * call is worth making. Short or ambiguous strings are left alone.
 */
export function needsTranslation(text: unknown, target: ReportLocale): text is string {
  if (typeof text !== 'string') return false;
  const body = text.replace(REVIEW_FLAG, '').trim();
  if (body.length < 3) return false;
  const vietnamese = VI_DIACRITICS.test(body);
  if (target === 'en') return vietnamese;
  return !vietnamese && /[a-z]{3,}(\s+[a-z]+){2,}/i.test(body);
}

interface Slot {
  text: string;
  apply: (translated: string) => void;
}

/** Keeps a trailing `[needs_human_review]` marker the UI reads separately. */
function withFlag(original: string, translated: string): string {
  return /\[needs_human_review\]/i.test(original)
    ? `${translated.trim()}\n[needs_human_review]`
    : translated;
}

function slotFor(
  slots: Slot[],
  target: ReportLocale,
  value: unknown,
  apply: (translated: string) => void,
) {
  if (!needsTranslation(value, target)) return;
  const original = value;
  slots.push({
    text: original.replace(REVIEW_FLAG, '').trim(),
    apply: (translated) => apply(withFlag(original, translated)),
  });
}

function listSlots(
  slots: Slot[],
  target: ReportLocale,
  owner: Record<string, unknown>,
  key: string,
) {
  const list = owner[key];
  if (!Array.isArray(list)) return;
  const copy = [...list];
  owner[key] = copy;
  copy.forEach((item, i) => slotFor(slots, target, item, (t) => { copy[i] = t; }));
}

function qaSlots(slots: Slot[], target: ReportLocale, qa: QAEntry) {
  slotFor(slots, target, qa.answer_summary, (t) => { qa.answer_summary = t; });
  if (qa.feedback) {
    qa.feedback = { ...qa.feedback };
    for (const key of ['strengths', 'weaknesses', 'improvementSuggestions']) {
      listSlots(slots, target, qa.feedback, key);
    }
  }
  if (qa.semantic_match) {
    qa.semantic_match = { ...qa.semantic_match };
    const match = qa.semantic_match;
    slotFor(slots, target, match.hr_notes, (t) => { match.hr_notes = t; });
  }
}

/**
 * Returns a copy of `session` whose AI-written analysis (summary, strengths,
 * improvements, recommendations, per-answer notes) is in `target`. The
 * interview questions and the candidate's own words are never translated.
 * Falls back to the original session when the translation call fails.
 */
export async function translateSessionReport(
  session: SessionDetail,
  target: ReportLocale,
  translate: Translate,
): Promise<SessionDetail> {
  const copy: SessionDetail = {
    ...session,
    summary: session.summary ? { ...session.summary } : null,
    questions: session.questions.map((q) => ({ ...q })),
  };
  const slots: Slot[] = [];
  const summary = copy.summary;
  if (summary) {
    for (const key of ['summaryText', 'summary_text', 'summary']) {
      slotFor(slots, target, summary[key], (t) => { summary[key] = t; });
    }
    for (const key of [
      'strengths',
      'areasForImprovement',
      'areas_for_improvement',
      'recommendations',
    ]) {
      listSlots(slots, target, summary, key);
    }
  }
  copy.questions.forEach((qa) => qaSlots(slots, target, qa));
  if (slots.length === 0) return session;

  try {
    const unique = [...new Set(slots.map((s) => s.text))];
    const out = await translate(unique, target);
    if (out.length !== unique.length) return session;
    const byText = new Map(unique.map((text, i) => [text, out[i]]));
    for (const slot of slots) slot.apply(byText.get(slot.text) ?? slot.text);
    return copy;
  } catch {
    return session;
  }
}
