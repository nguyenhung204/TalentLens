package workflow

import (
	"os"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
	"testing"
)

func containsString(list []string, s string) bool {
	for _, x := range list {
		if x == s {
			return true
		}
	}
	return false
}

var (
	viDiacritics   = regexp.MustCompile(`[ăâđêôơưàáảãạằắẳẵặầấẩẫậèéẻẽẹềếểễệìíỉĩịòóỏõọồốổỗộờớởỡợùúủũụừứửữựỳýỷỹỵ]`)
	enFunctionWord = regexp.MustCompile(`(?i)\b(the|and|you|your|please|question|thank|let's|ready)\b`)
	viAnhEm        = regexp.MustCompile(`(?i)(^|[^\p{L}])(anh|em|chị)([^\p{L}]|$)`)
)

// fixedTexts lists every workflow-owned spoken template, per language.
func fixedTexts(lang string) map[string]string {
	out := map[string]string{
		"firstNudge":     firstNudgeSpoken(lang),
		"secondNudge":    secondNudgeSpoken(lang),
		"silenceAdvance": silenceAdvanceSpoken(lang),
		"routeFallback":  routeFallbackSpoken(lang),
		"opening":        openingBridge(lang),
		"clarify":        clarifyFallbackSpoken(lang),
		"redirect":       redirectBarrierSpoken(lang),
		"closing":        closingSpoken(lang),
		"confirmTopic":   confirmFallbackSpoken(lang, "Kubernetes"),
		"confirmEmpty":   confirmFallbackSpoken(lang, ""),
		"followTopic":    followUpFallbackSpoken(lang, "Kubernetes"),
		"followEmpty":    followUpFallbackSpoken(lang, ""),
	}
	for i, b := range bridgePoolNext(lang) {
		out["bridge"+strconv.Itoa(i)] = b
	}
	return out
}

func TestFixedTexts_NoCrossLanguageLeak(t *testing.T) {
	t.Parallel()
	for name, text := range fixedTexts("en") {
		if viDiacritics.MatchString(strings.ToLower(text)) {
			t.Errorf("EN %s contains Vietnamese: %q", name, text)
		}
	}
	for name, text := range fixedTexts("vi") {
		low := strings.ToLower(text)
		if enFunctionWord.MatchString(low) {
			t.Errorf("VI %s contains English: %q", name, text)
		}
		if viAnhEm.MatchString(low) {
			t.Errorf("VI %s must address the candidate as tôi/bạn: %q", name, text)
		}
		if !viDiacritics.MatchString(low) {
			t.Errorf("VI %s is not Vietnamese: %q", name, text)
		}
	}
}

func TestClosingIsNeutralAndHonest(t *testing.T) {
	t.Parallel()
	for _, lang := range []string{"en", "vi"} {
		c := strings.ToLower(closingSpoken(lang))
		for _, banned := range []string{"technical", "soon", "sớm", "kỹ thuật"} {
			if strings.Contains(c, banned) {
				t.Errorf("closing %s must not contain %q: %q", lang, banned, c)
			}
		}
	}
	if !strings.Contains(closingSpoken("vi"), "bước tiếp theo") || !strings.Contains(closingSpoken("en"), "next step") {
		t.Fatal("closing must state the next step")
	}
}

func TestBridgePoolDeterministicAndVaried(t *testing.T) {
	t.Parallel()
	seen := map[string]struct{}{}
	for i := 0; i < 30; i++ {
		seed := "encourage|" + strconv.Itoa(i)
		a := routeBridgeSpoken("vi", seed)
		if a != routeBridgeSpoken("vi", seed) {
			t.Fatal("bridge pick must be deterministic")
		}
		if !containsString(bridgePoolNext("vi"), a) {
			t.Fatalf("bridge %q not in pool", a)
		}
		seen[a] = struct{}{}
	}
	if len(seen) < 3 {
		t.Fatalf("expected varied bridges, got %d distinct", len(seen))
	}
}

func TestSilenceLadder(t *testing.T) {
	t.Parallel()
	if SilenceAdvanceAfterSeconds < 45 {
		t.Fatalf("advance must wait >= 45 s, got %d", SilenceAdvanceAfterSeconds)
	}
	act, spoken := resolveSilenceEscalation(0, "vi")
	if act != "encourage" || !strings.Contains(spoken, "thoải mái suy nghĩ") {
		t.Fatalf("tier1 = %q %q", act, spoken)
	}
	act, spoken = resolveSilenceEscalation(1, "vi")
	if act != "encourage" || !strings.Contains(spoken, "nhắc lại câu hỏi") {
		t.Fatalf("tier2 = %q %q", act, spoken)
	}
	act, spoken = resolveSilenceEscalation(2, "vi")
	if act != "next" || !strings.HasPrefix(spoken, "Không sao") {
		t.Fatalf("tier3 = %q %q", act, spoken)
	}
	// The second nudge must survive the caps (not remapped to next early).
	if got := applyRouteCaps("encourage", 1, 0, 0, 0, 0, "vi", 0); got != "encourage" {
		t.Fatalf("second nudge capped early: %q", got)
	}
}

// TestSilenceLadderMatchesClientTiming keeps server tiers in sync with the
// browser's frontend/lib/interview/timing.ts.
func TestSilenceLadderMatchesClientTiming(t *testing.T) {
	t.Parallel()
	path := filepath.Join("..", "..", "..", "frontend", "lib", "interview", "timing.ts")
	raw, err := os.ReadFile(path)
	if err != nil {
		t.Skipf("frontend timing.ts not available: %v", err)
	}
	read := func(name string) int {
		m := regexp.MustCompile(`export const ` + name + ` = ([0-9_]+);`).FindStringSubmatch(string(raw))
		if m == nil {
			t.Fatalf("%s not found in timing.ts", name)
		}
		v, _ := strconv.Atoi(strings.ReplaceAll(m[1], "_", ""))
		return v
	}
	if got := read("NO_SPEECH_SILENCE_MS"); got != SilenceNudgeIntervalSeconds*1000 {
		t.Fatalf("NO_SPEECH_SILENCE_MS=%d, server interval=%ds", got, SilenceNudgeIntervalSeconds)
	}
	if got := read("SILENCE_ADVANCE_TOTAL_MS"); got != SilenceAdvanceAfterSeconds*1000 {
		t.Fatalf("SILENCE_ADVANCE_TOTAL_MS=%d, server=%ds", got, SilenceAdvanceAfterSeconds)
	}
	if got := read("MAX_NO_ANSWER_PER_QUESTION"); got != SilenceNudgesBeforeAdvance+1 {
		t.Fatalf("MAX_NO_ANSWER_PER_QUESTION=%d, want %d", got, SilenceNudgesBeforeAdvance+1)
	}
	if got := read("EXTRA_THINK_TIME_MS"); got != VoiceHoldSeconds*1000 {
		t.Fatalf("EXTRA_THINK_TIME_MS=%d, server spoken hold=%ds", got, VoiceHoldSeconds)
	}
}

func TestFollowUpPlaceholderLanguage(t *testing.T) {
	t.Parallel()
	if strings.Contains(followUpFallbackSpoken("en", ""), "điểm") || strings.Contains(confirmFallbackSpoken("en", ""), "điểm") {
		t.Fatal("EN placeholder must not be Vietnamese")
	}
}
