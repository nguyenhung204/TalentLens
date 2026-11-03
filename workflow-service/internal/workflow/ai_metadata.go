package workflow

import (
	"bytes"
	"encoding/json"
	"fmt"
	"strconv"
	"strings"
	"unicode/utf16"
	"unicode/utf8"

	"google.golang.org/grpc/metadata"
)

const (
	// defaultMetadataHistoryEntries / metadataHistoryByteBudget bound the
	// x-conversation-history header. gRPC servers reject header lists above
	// ~8-16KB (ResourceExhausted), and the escaped history otherwise grows
	// without bound over a long interview.
	defaultMetadataHistoryEntries = 12
	metadataHistoryByteBudget     = 6 * 1024
)

// buildBilingualMetadata constructs gRPC metadata headers for bilingual interview
// flow fields. These headers are extracted by the AI Service's gRPC servicer to
// determine language preference, interview phase, CV presence, and conversation context.
func buildBilingualMetadata(languagePreference, interviewPhase string, hasCV bool, conversationHistory []ConversationEntry) metadata.MD {
	// Default language preference to "en" if empty
	if languagePreference == "" {
		languagePreference = "en"
	}

	md := metadata.Pairs(
		"x-language-preference", languagePreference,
		"x-has-cv", strconv.FormatBool(hasCV),
	)

	if interviewPhase != "" {
		md.Set("x-interview-phase", interviewPhase)
	}

	if len(conversationHistory) > 0 {
		if encoded := encodeHistoryMetadata(conversationHistory, metadataHistoryMaxEntries(), metadataHistoryByteBudget); encoded != "" {
			md.Set("x-conversation-history", encoded)
		}
	}

	return md
}

// metadataHistoryEntry is the wire shape of one x-conversation-history item.
// The AI Service reads only role and text, so source/confidence are dropped
// to save header bytes.
type metadataHistoryEntry struct {
	Role string `json:"role"`
	Text string `json:"text"`
}

func metadataHistoryMaxEntries() int {
	return envInt("METADATA_HISTORY_MAX_ENTRIES", defaultMetadataHistoryEntries)
}

// encodeHistoryMetadata renders the most recent history entries as a JSON
// array that is legal gRPC metadata and at most budget bytes.
//
// gRPC metadata values must be printable ASCII (0x20-0x7E), so non-ASCII text
// is \u-escaped (6 bytes per Vietnamese letter instead of 2-3) — that, plus
// HTML escaping of <>& and per-entry source/confidence fields, is what
// inflated the header. Entries are kept newest-first until the budget is hit;
// a single oversized newest entry keeps the tail of its text.
func encodeHistoryMetadata(history []ConversationEntry, maxEntries, budget int) string {
	if maxEntries > 0 && len(history) > maxEntries {
		history = history[len(history)-maxEntries:]
	}
	// Encode each entry once; "[" + "]" + commas are accounted separately.
	encoded := make([]string, len(history))
	for i, entry := range history {
		encoded[i] = encodeMetadataEntry(entry)
	}
	total := 2 // brackets
	start := len(encoded)
	for i := len(encoded) - 1; i >= 0; i-- {
		cost := len(encoded[i])
		if start < len(encoded) {
			cost++ // comma
		}
		if total+cost > budget {
			break
		}
		total += cost
		start = i
	}
	if start == len(encoded) {
		if len(history) == 0 {
			return ""
		}
		// Newest entry alone exceeds the budget: keep the end of its text.
		last := history[len(history)-1]
		text := last.Text
		for len(text) > 0 {
			cut := len(text) / 2
			for cut < len(text) && !utf8.RuneStart(text[cut]) {
				cut++
			}
			text = text[cut:]
			candidate := encodeMetadataEntry(ConversationEntry{Role: last.Role, Text: "…" + text})
			if len(candidate)+2 <= budget {
				return "[" + candidate + "]"
			}
		}
		return ""
	}
	return "[" + strings.Join(encoded[start:], ",") + "]"
}

// encodeMetadataEntry marshals one entry without HTML escaping and then
// escapes non-ASCII so the result is valid JSON and legal gRPC metadata.
func encodeMetadataEntry(entry ConversationEntry) string {
	var buf bytes.Buffer
	enc := json.NewEncoder(&buf)
	enc.SetEscapeHTML(false)
	if err := enc.Encode(metadataHistoryEntry{Role: entry.Role, Text: entry.Text}); err != nil {
		return `{"role":"","text":""}`
	}
	return escapeJSONToPrintableASCII(strings.TrimRight(buf.String(), "\n"))
}

// escapeJSONToPrintableASCII rewrites non-ASCII runes as JSON \uXXXX escapes so
// the result remains valid JSON and legal gRPC metadata.
func escapeJSONToPrintableASCII(s string) string {
	var b strings.Builder
	b.Grow(len(s) + 16)
	for _, r := range s {
		if r >= 0x20 && r <= 0x7E {
			b.WriteRune(r)
			continue
		}
		if r < 0x10000 {
			fmt.Fprintf(&b, "\\u%04x", r)
			continue
		}
		r1, r2 := utf16.EncodeRune(r)
		fmt.Fprintf(&b, "\\u%04x\\u%04x", r1, r2)
	}
	return b.String()
}
