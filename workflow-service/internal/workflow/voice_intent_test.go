package workflow

import (
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

type voiceIntentCase struct {
	Text     string `json:"text"`
	Intent   string `json:"intent"`
	Residual string `json:"residual"`
}

func loadVoiceIntentCases(t *testing.T) []voiceIntentCase {
	t.Helper()
	raw, err := os.ReadFile(filepath.Join("testdata", "voice_intent_cases.json"))
	if err != nil {
		t.Fatalf("read vectors: %v", err)
	}
	var doc struct {
		Cases []voiceIntentCase `json:"cases"`
	}
	if err := json.Unmarshal(raw, &doc); err != nil {
		t.Fatalf("parse vectors: %v", err)
	}
	if len(doc.Cases) < 30 {
		t.Fatalf("expected the shared vector set, got %d cases", len(doc.Cases))
	}
	return doc.Cases
}

func TestMatchVoiceIntent_SharedVectors(t *testing.T) {
	t.Parallel()
	for _, tc := range loadVoiceIntentCases(t) {
		intent, residual := matchVoiceIntent(tc.Text)
		if intent != tc.Intent || residual != tc.Residual {
			t.Errorf("matchVoiceIntent(%q) = (%q, %q), want (%q, %q)",
				tc.Text, intent, residual, tc.Intent, tc.Residual)
		}
	}
}

func TestMatchVoiceIntent_LongAnswerNeverHijacked(t *testing.T) {
	t.Parallel()
	long := "Trong dự án trước tôi thường nhắc lại câu hỏi của khách hàng, sau đó tôi viết tài liệu đặc tả và thống nhất phạm vi với đội."
	if intent, _ := matchVoiceIntent(long); intent != "" {
		t.Fatalf("long answer mentioning nhắc lại must not match, got %q", intent)
	}
}

// The spoken hints (greeting + ~30 s silence step) must name a phrase the fast
// path actually recognises.
func TestSilenceHintNamesARecognisedPhrase(t *testing.T) {
	t.Parallel()
	for lang, phrase := range map[string]string{"vi": "nhắc lại câu hỏi", "en": "repeat the question"} {
		hint := secondNudgeSpoken(lang)
		if !strings.Contains(hint, phrase) {
			t.Fatalf("%s hint must quote %q: %q", lang, phrase, hint)
		}
		if intent, _ := matchVoiceIntent(phrase); intent != VoiceIntentRepeat {
			t.Fatalf("hinted phrase %q is not recognised", phrase)
		}
	}
}
