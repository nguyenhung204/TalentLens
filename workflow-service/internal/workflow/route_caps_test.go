package workflow

import (
	"strings"
	"testing"
)

func TestApplyRouteCaps(t *testing.T) {
	t.Parallel()

	cases := []struct {
		name                 string
		action               string
		encourageCount       int
		clarifyCount         int
		consecutiveRedirects int
		answerWords          int
		answerDurationMs     int64
		language             string
		followUpDepth        int
		want                 string
	}{
		{name: "encourage allowed", action: "encourage", want: "encourage"},
		{name: "encourage capped prefers clarify", action: "encourage", encourageCount: 1, want: "clarify"},
		{name: "encourage and clarify exhausted", action: "encourage", encourageCount: 1, clarifyCount: 1, want: "next"},
		{name: "clarify allowed", action: "clarify", want: "clarify"},
		{name: "clarify capped short answer", action: "clarify", clarifyCount: 1, answerWords: 5, want: "next"},
		{name: "clarify depth2 meaty en words", action: "clarify", clarifyCount: 1, answerWords: 35, language: "en", want: "clarify"},
		{name: "clarify depth2 short vi words", action: "clarify", clarifyCount: 1, answerWords: 35, language: "vi", want: "next"},
		{name: "clarify depth2 meaty vi words", action: "clarify", clarifyCount: 1, answerWords: 50, language: "vi", want: "clarify"},
		{name: "clarify depth2 meaty duration", action: "clarify", clarifyCount: 1, answerWords: 3, answerDurationMs: 12_000, want: "clarify"},
		{name: "clarify depth3 forced next", action: "clarify", clarifyCount: 2, answerWords: 80, want: "next"},
		{name: "redirect allowed once", action: "redirect", want: "redirect"},
		{name: "redirect capped", action: "redirect", consecutiveRedirects: 1, want: "next"},
		{name: "next passthrough", action: "next", want: "next"},
		{name: "wait preserved after encourage", action: "wait", encourageCount: 1, want: "wait"},
		{name: "wait preserved even with other counters", action: "wait", encourageCount: 1, clarifyCount: 1, want: "wait"},
		{name: "unknown becomes next", action: "score", want: "next"},
		{name: "case normalize", action: "Encourage", want: "encourage"},
		{name: "follow_up passthrough", action: "follow_up", want: "follow_up"},
		{name: "confirm passthrough", action: "confirm", want: "confirm"},
		{name: "clarify after follow_up becomes next", action: "clarify", followUpDepth: 1, want: "next"},
		{name: "clarify allowed when follow_up depth zero", action: "clarify", want: "clarify"},
	}

	for _, tc := range cases {
		tc := tc
		t.Run(tc.name, func(t *testing.T) {
			t.Parallel()
			lang := tc.language
			if lang == "" {
				lang = "en"
			}
			got := applyRouteCaps(
				tc.action,
				tc.encourageCount,
				tc.clarifyCount,
				tc.consecutiveRedirects,
				tc.answerWords,
				tc.answerDurationMs,
				lang,
				tc.followUpDepth,
			)
			if got != tc.want {
				t.Fatalf("applyRouteCaps(...) = %q, want %q", got, tc.want)
			}
		})
	}
}

func TestPrependAcknowledge(t *testing.T) {
	t.Parallel()
	got := prependAcknowledge("Thank you.", "What is your biggest strength?")
	if got != "Thank you. What is your biggest strength?" {
		t.Fatalf("unexpected prepend: %q", got)
	}
	needStop := prependAcknowledge("Got it", "What is REST?")
	if needStop != "Got it. What is REST?" {
		t.Fatalf("expected sentence split, got %q", needStop)
	}
	dup := prependAcknowledge("Thanks. What is your biggest strength?", "What is your biggest strength?")
	if dup != "Thanks. What is your biggest strength?" {
		t.Fatalf("expected no double question, got %q", dup)
	}
}

func TestRedirectBarrierSpoken(t *testing.T) {
	t.Parallel()
	en := redirectBarrierSpoken("en")
	if !strings.Contains(strings.ToLower(en), "hr") {
		t.Fatalf("expected HR boundary in EN barrier, got %q", en)
	}
	vi := redirectBarrierSpoken("vi")
	if vi == "" || !strings.Contains(strings.ToLower(vi), "hr") {
		t.Fatalf("expected HR boundary in VI barrier, got %q", vi)
	}
}

func TestResolveSpokenAfterCaps_KeepsLLMBridge(t *testing.T) {
	t.Parallel()
	bridge := "Tôi hiểu bạn chưa sẵn sàng. Hãy thử chia sẻ một điểm mạnh."
	got := resolveSpokenAfterCaps("encourage", "next", bridge, "vi", "")
	if got != routeFallbackSpoken("vi") {
		t.Fatalf("expected next fallback when caps remap encourage→next, got %q", got)
	}
	clarify := resolveSpokenAfterCaps("encourage", "clarify", bridge, "vi", "")
	if clarify != clarifyFallbackSpoken("vi") {
		t.Fatalf("expected clarify fallback when caps remap encourage→clarify, got %q", clarify)
	}
	same := resolveSpokenAfterCaps("encourage", "encourage", bridge, "vi", "")
	if same != bridge {
		t.Fatalf("expected LLM bridge kept when action matches, got %q", same)
	}
	fallback := resolveSpokenAfterCaps("encourage", "clarify", "", "vi", "")
	if fallback != clarifyFallbackSpoken("vi") {
		t.Fatalf("expected clarify fallback when spoken empty, got %q", fallback)
	}
	nextFallback := resolveSpokenAfterCaps("encourage", "next", "", "vi", "")
	if nextFallback != routeFallbackSpoken("vi") {
		t.Fatalf("expected route fallback when spoken empty, got %q", nextFallback)
	}
	redirect := resolveSpokenAfterCaps("redirect", "next", "ignored", "vi", "")
	if redirect != redirectBarrierSpoken("vi") {
		t.Fatalf("expected redirect barrier, got %q", redirect)
	}
}
