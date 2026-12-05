package workflow

import (
	"sort"
	"strings"
	"unicode"
)

// Voice intents a candidate can speak instead of answering. They are detected
// by a deterministic phrase matcher (no LLM) so the reply is instant and
// replay-safe; paraphrases the matcher misses still reach the LLM router,
// which handles them as a meta turn.
//
// The SAME algorithm and phrase lists live in
//   - api-gateway/src/realtime/voice-intent.ts (flushes the STT final at once)
//   - frontend/lib/interview/voice-intent.ts (submits the turn at once)
//
// All three are pinned to testdata/voice_intent_cases.json.
const (
	VoiceIntentRepeat = "repeat"
	VoiceIntentHold   = "hold"

	// voiceIntentMaxWords bounds the intent part of an utterance so a real
	// answer that merely mentions "nhắc lại" is never hijacked.
	voiceIntentMaxWords = 10
)

type intentToken struct {
	text  string
	start int // byte offset of the token in the original string
}

type fillerPhrase struct {
	tokens []string
	// marker: the filler is an explicit request/address ("bạn", "could you",
	// "được không"), which makes a bare verb like "nói lại" a real request.
	marker bool
}

// canonicalPronouns folds Vietnamese first-person pronouns so one phrase
// covers "tôi / mình / em / tớ / tui".
var canonicalPronouns = map[string]string{"mình": "tôi", "em": "tôi", "tớ": "tôi", "tui": "tôi"}

var repeatStrongPhrases = phraseSet(
	// Vietnamese
	"nhắc lại câu hỏi", "nhắc lại câu đó", "nhắc lại câu này", "nói lại câu hỏi",
	"lặp lại câu hỏi", "đọc lại câu hỏi", "nhắc lại câu hỏi vừa rồi",
	// STT often hears "lại" as "là" in this exact request.
	"nhắc là câu hỏi", "nói là câu hỏi",
	"tôi chưa nghe rõ", "tôi không nghe rõ", "tôi nghe không rõ", "tôi nghe chưa rõ",
	"tôi chưa nghe kịp", "tôi không nghe kịp", "tôi chưa nghe thấy", "tôi không nghe thấy",
	"chưa nghe rõ", "không nghe rõ", "nghe không rõ", "nghe chưa rõ", "chưa nghe kịp",
	"câu hỏi là gì", "câu hỏi là gì vậy", "câu hỏi là gì thế", "câu hỏi là sao",
	"câu hỏi gì", "bạn vừa hỏi gì", "vừa hỏi gì", "bạn hỏi gì", "bạn nói gì",
	"bạn vừa nói gì", "hỏi gì cơ", "nói gì cơ",
	// English
	"repeat the question", "repeat that", "repeat it", "repeat the last question",
	"say that again", "say it again", "say again", "come again", "one more time",
	"pardon", "pardon me", "i beg your pardon", "beg your pardon",
	"what was the question", "what is the question", "whats the question", "what was that",
	"i didnt catch that", "i didnt catch it", "didnt catch that", "i didnt quite catch that",
	"i didnt hear that", "i didnt hear you", "i didnt hear the question",
	"i couldnt hear you", "i couldnt hear that", "i missed that", "i missed the question",
	"i didnt get that",
)

// repeatWeakPhrases are bare verbs; they count only when the whole utterance
// is the request or when an explicit request marker surrounds them.
var repeatWeakPhrases = phraseSet(
	"nhắc lại", "nói lại", "lặp lại", "đọc lại", "hỏi lại", "gì cơ", "sao cơ",
	"repeat", "again",
)

var holdPhrases = phraseSet(
	// Vietnamese
	"để tôi suy nghĩ", "để tôi nghĩ", "cho tôi suy nghĩ", "cho tôi nghĩ",
	"cho tôi vài giây", "cho tôi mấy giây", "cho tôi một giây", "cho tôi một phút",
	"cho tôi chút thời gian", "cho tôi thêm thời gian", "cho tôi thêm chút thời gian",
	"cho tôi một chút thời gian", "cho tôi thời gian suy nghĩ", "cho tôi suy nghĩ thêm",
	"đợi tôi", "chờ tôi", "đợi chút", "chờ chút", "đợi một chút", "chờ một chút",
	"tôi cần suy nghĩ", "tôi cần suy nghĩ thêm", "tôi cần thời gian", "tôi cần thời gian suy nghĩ",
	"tôi suy nghĩ", "suy nghĩ chút", "suy nghĩ một chút",
	// English
	"let me think", "let me think about it", "let me think about that",
	"let me think for a moment", "let me think for a second",
	"give me a moment", "give me a second", "give me a sec", "give me a minute",
	"give me some time", "give me a few seconds",
	"one moment", "one second", "one sec", "just a moment", "just a second", "just a sec",
	"hold on", "wait a moment", "wait a second", "wait a sec",
	"i need a moment", "i need a minute", "i need a second", "i need some time",
	"i need time to think", "i need to think", "let me take a moment",
	"can i have a moment", "can i have a minute", "can i think about it", "can i take a moment",
)

var leadingFillers = fillerList(
	[]string{
		"xin lỗi", "xin lỗi bạn", "bạn ơi", "anh ơi", "chị ơi", "bạn", "anh", "chị",
		"làm ơn", "bạn làm ơn", "bạn có thể", "có thể", "phiền bạn",
		"sorry", "im sorry", "excuse me", "could you", "can you", "would you",
		"could you please", "can you please", "would you please", "please",
	},
	[]string{
		"à", "ừm", "ờ", "ừ", "dạ", "vâng", "ơi", "mà", "à mà",
		"um", "uh", "oh", "hmm", "ok", "okay", "so", "well", "hey",
	},
)

var trailingFillers = fillerList(
	[]string{
		"được không", "được không ạ", "giúp tôi", "giùm tôi", "hộ tôi", "giúp",
		"please", "for me", "đi", "với", "không", "được chứ",
	},
	[]string{
		"ạ", "nhé", "nha", "nhỉ", "vậy", "thế", "cơ", "đã", "chứ", "lắm", "chút", "một chút",
		"lần nữa", "một lần nữa", "nữa", "again", "one more time", "thanks", "thank you",
		"ok", "okay",
	},
)

// residualFillerTokens: a residual made only of these is not an answer.
var residualFillerTokens = phraseSet(
	"à", "ừm", "ờ", "ừ", "dạ", "vâng", "ơi", "mà", "xin", "lỗi", "bạn", "anh", "chị",
	"tôi", "và", "nhưng", "um", "uh", "oh", "hmm", "ok", "okay", "so", "well", "hey",
	"sorry", "im", "i", "excuse", "me", "and", "but",
)

func phraseSet(phrases ...string) map[string]bool {
	out := make(map[string]bool, len(phrases))
	for _, p := range phrases {
		out[joinTokens(tokenTexts(tokenizeIntent(p)))] = true
	}
	return out
}

// fillerList builds the filler table, longest phrase first so the strip is
// greedy and identical across implementations.
func fillerList(markers, plain []string) []fillerPhrase {
	out := make([]fillerPhrase, 0, len(markers)+len(plain))
	for _, p := range markers {
		out = append(out, fillerPhrase{tokens: tokenTexts(tokenizeIntent(p)), marker: true})
	}
	for _, p := range plain {
		out = append(out, fillerPhrase{tokens: tokenTexts(tokenizeIntent(p)), marker: false})
	}
	sort.SliceStable(out, func(i, j int) bool { return len(out[i].tokens) > len(out[j].tokens) })
	return out
}

// tokenizeIntent lowercases, drops apostrophes (didn't → didnt), splits on
// anything that is not a letter, mark or number, and folds VI pronouns.
func tokenizeIntent(text string) []intentToken {
	var tokens []intentToken
	var b strings.Builder
	start := -1
	flush := func() {
		if start >= 0 {
			word := b.String()
			if canon, ok := canonicalPronouns[word]; ok {
				word = canon
			}
			tokens = append(tokens, intentToken{text: word, start: start})
		}
		b.Reset()
		start = -1
	}
	for i, r := range text {
		switch {
		case r == '\'' || r == '’':
			continue
		case unicode.IsLetter(r) || unicode.IsMark(r) || unicode.IsNumber(r):
			if start < 0 {
				start = i
			}
			b.WriteRune(unicode.ToLower(r))
		default:
			flush()
		}
	}
	flush()
	return tokens
}

func tokenTexts(tokens []intentToken) []string {
	out := make([]string, len(tokens))
	for i, t := range tokens {
		out[i] = t.text
	}
	return out
}

func joinTokens(tokens []string) string { return strings.Join(tokens, " ") }

func hasPrefixTokens(tokens, prefix []string) bool {
	if len(prefix) == 0 || len(prefix) > len(tokens) {
		return false
	}
	for i := range prefix {
		if tokens[i] != prefix[i] {
			return false
		}
	}
	return true
}

func hasSuffixTokens(tokens, suffix []string) bool {
	if len(suffix) == 0 || len(suffix) > len(tokens) {
		return false
	}
	off := len(tokens) - len(suffix)
	for i := range suffix {
		if tokens[off+i] != suffix[i] {
			return false
		}
	}
	return true
}

// classifyIntentWindow checks the window against the phrase sets, peeling one
// leading filler (else one trailing filler) at a time until it matches or
// nothing more can be peeled.
func classifyIntentWindow(tokens []string) (intent string, weak bool, marker bool) {
	cur := tokens
	for len(cur) > 0 {
		key := joinTokens(cur)
		switch {
		case repeatStrongPhrases[key]:
			return VoiceIntentRepeat, false, marker
		case holdPhrases[key]:
			return VoiceIntentHold, false, marker
		case repeatWeakPhrases[key]:
			return VoiceIntentRepeat, true, marker
		}
		peeled := false
		for _, f := range leadingFillers {
			if len(f.tokens) < len(cur) && hasPrefixTokens(cur, f.tokens) {
				cur = cur[len(f.tokens):]
				marker = marker || f.marker
				peeled = true
				break
			}
		}
		if peeled {
			continue
		}
		for _, f := range trailingFillers {
			if len(f.tokens) < len(cur) && hasSuffixTokens(cur, f.tokens) {
				cur = cur[:len(cur)-len(f.tokens)]
				marker = marker || f.marker
				peeled = true
				break
			}
		}
		if !peeled {
			break
		}
	}
	return "", false, false
}

// cleanIntentResidual trims the text spoken before the intent and peels
// trailing filler words ("..., à mà", ". Sorry"); filler-only residue
// ("Xin lỗi,") is not an answer.
func cleanIntentResidual(text string) string {
	trimmed := text
	for {
		trimmed = strings.TrimRightFunc(trimmed, func(r rune) bool {
			return unicode.IsSpace(r) || unicode.IsPunct(r)
		})
		tokens := tokenizeIntent(trimmed)
		if len(tokens) == 0 {
			return ""
		}
		last := tokens[len(tokens)-1]
		if !residualFillerTokens[last.text] {
			return strings.TrimSpace(trimmed)
		}
		trimmed = trimmed[:last.start]
	}
}

func isIntentClauseBreak(r rune) bool {
	switch r {
	case '.', '!', '?', ';', ',', '\n', '…':
		return true
	}
	return false
}

// clauseStarts returns the byte offsets where each non-empty clause starts.
func clauseStarts(text string) []int {
	var starts []int
	inClause := false
	for i, r := range text {
		if isIntentClauseBreak(r) {
			inClause = false
			continue
		}
		if !inClause {
			starts = append(starts, i)
			inClause = true
		}
	}
	return starts
}

// matchVoiceIntent reports whether the utterance ENDS with a voice intent
// ("nhắc lại câu hỏi", "let me think", ...). residual is any real answer text
// spoken before the intent; it must be kept as part of the answer.
func matchVoiceIntent(text string) (intent, residual string) {
	starts := clauseStarts(text)
	// 1) Whole trailing clauses: "Xin lỗi, bạn nhắc lại câu hỏi được không?"
	for k := 1; k <= len(starts); k++ {
		start := starts[len(starts)-k]
		tokens := tokenTexts(tokenizeIntent(text[start:]))
		if len(tokens) == 0 {
			continue
		}
		if len(tokens) > voiceIntentMaxWords {
			break
		}
		found, weak, marker := classifyIntentWindow(tokens)
		if found == "" {
			continue
		}
		rest := cleanIntentResidual(text[:start])
		if rest != "" && weak && !marker {
			// "Hệ thống sẽ, ừm, nhắc lại" — a bare verb after an answer is
			// part of the answer, not a request (a wider tail may still
			// carry an explicit marker: "..., bạn ơi, nhắc lại").
			continue
		}
		return found, rest
	}
	// 2) Unpunctuated STT: "...dùng REST bạn nhắc lại câu hỏi được không".
	// The intent must open with an explicit request marker.
	if len(starts) == 0 {
		return "", ""
	}
	last := starts[len(starts)-1]
	clause := tokenizeIntent(text[last:])
	from := len(clause) - voiceIntentMaxWords
	if from < 1 {
		from = 1
	}
	for i := from; i < len(clause); i++ {
		window := tokenTexts(clause[i:])
		if !startsWithRequestMarker(window) {
			continue
		}
		found, _, _ := classifyIntentWindow(window)
		if found == "" {
			continue
		}
		return found, cleanIntentResidual(text[:last+clause[i].start])
	}
	return "", ""
}

func startsWithRequestMarker(tokens []string) bool {
	for _, f := range leadingFillers {
		if f.marker && hasPrefixTokens(tokens, f.tokens) {
			return true
		}
	}
	return false
}
