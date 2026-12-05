/**
 * Spoken "repeat the question" / "give me a moment" detection.
 *
 * Port of workflow-service `internal/workflow/voice_intent.go` (the authority
 * that answers the request) — same algorithm, same phrase lists. The gateway
 * only uses it to flush such a short STT final at once instead of coalescing
 * it, so the room can submit the turn immediately. All copies (Go, gateway,
 * frontend `lib/interview/voice-intent.ts`) are pinned to
 * workflow-service/internal/workflow/testdata/voice_intent_cases.json.
 */

export type VoiceIntent = 'repeat' | 'hold';

export interface VoiceIntentMatch {
  intent: VoiceIntent | '';
  /** Answer text spoken before the request; kept as part of the answer. */
  residual: string;
}

/** Bounds the intent part so a real answer is never hijacked. */
export const VOICE_INTENT_MAX_WORDS = 10;

interface IntentToken {
  text: string;
  start: number;
}

interface FillerPhrase {
  tokens: string[];
  marker: boolean;
}

const CANONICAL_PRONOUNS: Record<string, string> = {
  mình: 'tôi',
  em: 'tôi',
  tớ: 'tôi',
  tui: 'tôi',
};

const WORD_CHAR_RE = /[\p{L}\p{M}\p{N}]/u;

function tokenizeIntent(text: string): IntentToken[] {
  const tokens: IntentToken[] = [];
  let word = '';
  let start = -1;
  const flush = () => {
    if (start >= 0) {
      tokens.push({ text: CANONICAL_PRONOUNS[word] ?? word, start });
    }
    word = '';
    start = -1;
  };
  let index = 0;
  for (const ch of text) {
    if (ch === "'" || ch === '’') {
      // dropped: didn't -> didnt
    } else if (WORD_CHAR_RE.test(ch)) {
      if (start < 0) start = index;
      word += ch.toLowerCase();
    } else {
      flush();
    }
    index += ch.length;
  }
  flush();
  return tokens;
}

const texts = (tokens: IntentToken[]): string[] => tokens.map((t) => t.text);

function phraseSet(phrases: string[]): Set<string> {
  return new Set(phrases.map((p) => texts(tokenizeIntent(p)).join(' ')));
}

function fillerList(markers: string[], plain: string[]): FillerPhrase[] {
  const list: FillerPhrase[] = [
    ...markers.map((p) => ({ tokens: texts(tokenizeIntent(p)), marker: true })),
    ...plain.map((p) => ({ tokens: texts(tokenizeIntent(p)), marker: false })),
  ];
  // Stable sort, longest first (Array.prototype.sort is stable).
  return list.sort((a, b) => b.tokens.length - a.tokens.length);
}

// prettier-ignore
const REPEAT_STRONG = phraseSet([
  'nhắc lại câu hỏi', 'nhắc lại câu đó', 'nhắc lại câu này', 'nói lại câu hỏi',
  'lặp lại câu hỏi', 'đọc lại câu hỏi', 'nhắc lại câu hỏi vừa rồi',
  // STT often hears "lại" as "là" in this exact request.
  'nhắc là câu hỏi', 'nói là câu hỏi',
  'tôi chưa nghe rõ', 'tôi không nghe rõ', 'tôi nghe không rõ', 'tôi nghe chưa rõ',
  'tôi chưa nghe kịp', 'tôi không nghe kịp', 'tôi chưa nghe thấy', 'tôi không nghe thấy',
  'chưa nghe rõ', 'không nghe rõ', 'nghe không rõ', 'nghe chưa rõ', 'chưa nghe kịp',
  'câu hỏi là gì', 'câu hỏi là gì vậy', 'câu hỏi là gì thế', 'câu hỏi là sao',
  'câu hỏi gì', 'bạn vừa hỏi gì', 'vừa hỏi gì', 'bạn hỏi gì', 'bạn nói gì',
  'bạn vừa nói gì', 'hỏi gì cơ', 'nói gì cơ',
  'repeat the question', 'repeat that', 'repeat it', 'repeat the last question',
  'say that again', 'say it again', 'say again', 'come again', 'one more time',
  'pardon', 'pardon me', 'i beg your pardon', 'beg your pardon',
  'what was the question', 'what is the question', 'whats the question', 'what was that',
  'i didnt catch that', 'i didnt catch it', 'didnt catch that', 'i didnt quite catch that',
  'i didnt hear that', 'i didnt hear you', 'i didnt hear the question',
  'i couldnt hear you', 'i couldnt hear that', 'i missed that', 'i missed the question',
  'i didnt get that',
]);

// prettier-ignore
const REPEAT_WEAK = phraseSet([
  'nhắc lại', 'nói lại', 'lặp lại', 'đọc lại', 'hỏi lại', 'gì cơ', 'sao cơ',
  'repeat', 'again',
]);

// prettier-ignore
const HOLD = phraseSet([
  'để tôi suy nghĩ', 'để tôi nghĩ', 'cho tôi suy nghĩ', 'cho tôi nghĩ',
  'cho tôi vài giây', 'cho tôi mấy giây', 'cho tôi một giây', 'cho tôi một phút',
  'cho tôi chút thời gian', 'cho tôi thêm thời gian', 'cho tôi thêm chút thời gian',
  'cho tôi một chút thời gian', 'cho tôi thời gian suy nghĩ', 'cho tôi suy nghĩ thêm',
  'đợi tôi', 'chờ tôi', 'đợi chút', 'chờ chút', 'đợi một chút', 'chờ một chút',
  'tôi cần suy nghĩ', 'tôi cần suy nghĩ thêm', 'tôi cần thời gian', 'tôi cần thời gian suy nghĩ',
  'tôi suy nghĩ', 'suy nghĩ chút', 'suy nghĩ một chút',
  'let me think', 'let me think about it', 'let me think about that',
  'let me think for a moment', 'let me think for a second',
  'give me a moment', 'give me a second', 'give me a sec', 'give me a minute',
  'give me some time', 'give me a few seconds',
  'one moment', 'one second', 'one sec', 'just a moment', 'just a second', 'just a sec',
  'hold on', 'wait a moment', 'wait a second', 'wait a sec',
  'i need a moment', 'i need a minute', 'i need a second', 'i need some time',
  'i need time to think', 'i need to think', 'let me take a moment',
  'can i have a moment', 'can i have a minute', 'can i think about it', 'can i take a moment',
]);

// prettier-ignore
const LEADING_FILLERS = fillerList(
  [
    'xin lỗi', 'xin lỗi bạn', 'bạn ơi', 'anh ơi', 'chị ơi', 'bạn', 'anh', 'chị',
    'làm ơn', 'bạn làm ơn', 'bạn có thể', 'có thể', 'phiền bạn',
    'sorry', 'im sorry', 'excuse me', 'could you', 'can you', 'would you',
    'could you please', 'can you please', 'would you please', 'please',
  ],
  [
    'à', 'ừm', 'ờ', 'ừ', 'dạ', 'vâng', 'ơi', 'mà', 'à mà',
    'um', 'uh', 'oh', 'hmm', 'ok', 'okay', 'so', 'well', 'hey',
  ],
);

// prettier-ignore
const TRAILING_FILLERS = fillerList(
  [
    'được không', 'được không ạ', 'giúp tôi', 'giùm tôi', 'hộ tôi', 'giúp',
    'please', 'for me', 'đi', 'với', 'không', 'được chứ',
  ],
  [
    'ạ', 'nhé', 'nha', 'nhỉ', 'vậy', 'thế', 'cơ', 'đã', 'chứ', 'lắm', 'chút', 'một chút',
    'lần nữa', 'một lần nữa', 'nữa', 'again', 'one more time', 'thanks', 'thank you',
    'ok', 'okay',
  ],
);

// prettier-ignore
const RESIDUAL_FILLER_TOKENS = phraseSet([
  'à', 'ừm', 'ờ', 'ừ', 'dạ', 'vâng', 'ơi', 'mà', 'xin', 'lỗi', 'bạn', 'anh', 'chị',
  'tôi', 'và', 'nhưng', 'um', 'uh', 'oh', 'hmm', 'ok', 'okay', 'so', 'well', 'hey',
  'sorry', 'im', 'i', 'excuse', 'me', 'and', 'but',
]);

function hasPrefix(tokens: string[], prefix: string[]): boolean {
  if (prefix.length === 0 || prefix.length > tokens.length) return false;
  return prefix.every((t, i) => tokens[i] === t);
}

function hasSuffix(tokens: string[], suffix: string[]): boolean {
  if (suffix.length === 0 || suffix.length > tokens.length) return false;
  const off = tokens.length - suffix.length;
  return suffix.every((t, i) => tokens[off + i] === t);
}

function classifyWindow(tokens: string[]): {
  intent: VoiceIntent | '';
  weak: boolean;
  marker: boolean;
} {
  let cur = tokens;
  let marker = false;
  while (cur.length > 0) {
    const key = cur.join(' ');
    if (REPEAT_STRONG.has(key))
      return { intent: 'repeat', weak: false, marker };
    if (HOLD.has(key)) return { intent: 'hold', weak: false, marker };
    if (REPEAT_WEAK.has(key)) return { intent: 'repeat', weak: true, marker };
    const lead = LEADING_FILLERS.find(
      (f) => f.tokens.length < cur.length && hasPrefix(cur, f.tokens),
    );
    if (lead) {
      cur = cur.slice(lead.tokens.length);
      marker = marker || lead.marker;
      continue;
    }
    const trail = TRAILING_FILLERS.find(
      (f) => f.tokens.length < cur.length && hasSuffix(cur, f.tokens),
    );
    if (!trail) break;
    cur = cur.slice(0, cur.length - trail.tokens.length);
    marker = marker || trail.marker;
  }
  return { intent: '', weak: false, marker: false };
}

function cleanResidual(text: string): string {
  let trimmed = text;
  for (;;) {
    trimmed = trimmed.replace(/[\s\p{P}]+$/u, '');
    const tokens = tokenizeIntent(trimmed);
    if (tokens.length === 0) return '';
    const last = tokens[tokens.length - 1];
    if (!RESIDUAL_FILLER_TOKENS.has(last.text)) return trimmed.trim();
    trimmed = trimmed.slice(0, last.start);
  }
}

const CLAUSE_BREAKS = new Set(['.', '!', '?', ';', ',', '\n', '…']);

function clauseStarts(text: string): number[] {
  const starts: number[] = [];
  let inClause = false;
  let index = 0;
  for (const ch of text) {
    if (CLAUSE_BREAKS.has(ch)) {
      inClause = false;
    } else if (!inClause) {
      starts.push(index);
      inClause = true;
    }
    index += ch.length;
  }
  return starts;
}

function startsWithRequestMarker(tokens: string[]): boolean {
  return LEADING_FILLERS.some((f) => f.marker && hasPrefix(tokens, f.tokens));
}

/** Does the utterance END with a spoken repeat / hold request? */
export function matchVoiceIntent(text: string): VoiceIntentMatch {
  const source = text ?? '';
  const starts = clauseStarts(source);
  for (let k = 1; k <= starts.length; k += 1) {
    const start = starts[starts.length - k];
    const tokens = texts(tokenizeIntent(source.slice(start)));
    if (tokens.length === 0) continue;
    if (tokens.length > VOICE_INTENT_MAX_WORDS) break;
    const found = classifyWindow(tokens);
    if (!found.intent) continue;
    const residual = cleanResidual(source.slice(0, start));
    if (residual && found.weak && !found.marker) continue;
    return { intent: found.intent, residual };
  }
  if (starts.length === 0) return { intent: '', residual: '' };
  const last = starts[starts.length - 1];
  const clause = tokenizeIntent(source.slice(last));
  const from = Math.max(1, clause.length - VOICE_INTENT_MAX_WORDS);
  for (let i = from; i < clause.length; i += 1) {
    const window = texts(clause.slice(i));
    if (!startsWithRequestMarker(window)) continue;
    const found = classifyWindow(window);
    if (!found.intent) continue;
    return {
      intent: found.intent,
      residual: cleanResidual(source.slice(0, last + clause[i].start)),
    };
  }
  return { intent: '', residual: '' };
}
