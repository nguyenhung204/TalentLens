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
