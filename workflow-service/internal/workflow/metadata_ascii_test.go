package workflow

import (
	"encoding/json"
	"strings"
	"testing"
)

func TestEscapeJSONToPrintableASCII_PreservesJSONAndASCII(t *testing.T) {
	entries := []ConversationEntry{
		{Role: "ai", Text: "Thank you for sharing that perspective…"},
		{Role: "candidate", Text: "I love turning an idea into something real."},
		{Role: "ai", Text: "Could you elaborate — what’s next?"},
	}
	raw, err := json.Marshal(entries)
	if err != nil {
		t.Fatal(err)
	}
	escaped := escapeJSONToPrintableASCII(string(raw))
	for _, r := range escaped {
		if r < 0x20 || r > 0x7E {
			t.Fatalf("non-printable rune U+%04X in escaped metadata", r)
		}
	}
	var decoded []ConversationEntry
	if err := json.Unmarshal([]byte(escaped), &decoded); err != nil {
		t.Fatalf("escaped value is not valid JSON: %v\n%s", err, escaped)
	}
	if len(decoded) != 3 {
		t.Fatalf("decoded len=%d", len(decoded))
	}
	if !strings.Contains(decoded[0].Text, "perspective") {
		t.Fatalf("ellipsis round-trip lost text: %q", decoded[0].Text)
	}
	if !strings.Contains(decoded[0].Text, "…") {
		t.Fatalf("expected ellipsis restored from \\u escape, got %q", decoded[0].Text)
	}
}

func TestBuildBilingualMetadata_HistoryIsPrintableASCII(t *testing.T) {
	md := buildBilingualMetadata("en", "questioning", true, []ConversationEntry{
		{Role: "candidate", Text: "I don’t know — café résumé…"},
	})
	vals := md.Get("x-conversation-history")
	if len(vals) != 1 {
		t.Fatalf("expected history header, got %v", vals)
	}
	for _, r := range vals[0] {
		if r < 0x20 || r > 0x7E {
			t.Fatalf("header has non-printable U+%04X", r)
		}
	}
}

func TestEncodeHistoryMetadata_TrimsToEntriesAndBudget(t *testing.T) {
	history := make([]ConversationEntry, 0, 40)
	for i := 0; i < 40; i++ {
		history = append(history, ConversationEntry{
			Role:       "candidate",
			Text:       strings.Repeat("Tôi đã làm việc với Kafka <và> Go. ", 10),
			Source:     "official_answer",
			Confidence: 1,
		})
	}
	history[len(history)-1].Text = "newest answer"

	encoded := encodeHistoryMetadata(history, 12, 6*1024)
	if len(encoded) > 6*1024 {
		t.Fatalf("encoded history %d bytes exceeds budget", len(encoded))
	}
	for _, r := range encoded {
		if r < 0x20 || r > 0x7E {
			t.Fatalf("header has non-printable U+%04X", r)
		}
	}
	if strings.Contains(encoded, "\\"+"u003c") {
		t.Fatalf("HTML escaping should be disabled: %s", encoded[:80])
	}
	var decoded []ConversationEntry
	if err := json.Unmarshal([]byte(encoded), &decoded); err != nil {
		t.Fatalf("not valid JSON: %v", err)
	}
	if len(decoded) == 0 || len(decoded) > 12 {
		t.Fatalf("decoded %d entries, want 1..12", len(decoded))
	}
	if decoded[len(decoded)-1].Text != "newest answer" {
		t.Fatalf("newest entry must be kept, got %q", decoded[len(decoded)-1].Text)
	}
	if !strings.Contains(decoded[0].Text, "Tôi") {
		t.Fatalf("non-ASCII text must round-trip, got %q", decoded[0].Text)
	}
}

func TestEncodeHistoryMetadata_OversizedNewestEntryKeepsTail(t *testing.T) {
	long := strings.Repeat("ạ", 5000) + " END"
	encoded := encodeHistoryMetadata([]ConversationEntry{{Role: "candidate", Text: long}}, 12, 1024)
	if encoded == "" || len(encoded) > 1024 {
		t.Fatalf("want non-empty header within budget, got %d bytes", len(encoded))
	}
	var decoded []ConversationEntry
	if err := json.Unmarshal([]byte(encoded), &decoded); err != nil {
		t.Fatalf("not valid JSON: %v", err)
	}
	if len(decoded) != 1 || !strings.HasSuffix(decoded[0].Text, " END") {
		t.Fatalf("expected tail of the newest entry, got %+v", decoded)
	}
}
