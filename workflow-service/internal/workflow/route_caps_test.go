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
		want                 string
	}{
		{name: "encourage allowed", action: "encourage", want: "encourage"},
		{name: "encourage capped prefers clarify", action: "encourage", encourageCount: 1, want: "clarify"},
		{name: "encourage and clarify exhausted", action: "encourage", encourageCount: 1, clarifyCount: 1, want: "next"},
		{name: "clarify allowed", action: "clarify", want: "clarify"},
		{name: "clarify capped", action: "clarify", clarifyCount: 1, want: "next"},
		{name: "redirect allowed once", action: "redirect", want: "redirect"},
		{name: "redirect capped", action: "redirect", consecutiveRedirects: 1, want: "next"},
		{name: "next passthrough", action: "next", want: "next"},
		{name: "unknown becomes next", action: "score", want: "next"},
		{name: "case normalize", action: "Encourage", want: "encourage"},
	}

	for _, tc := range cases {
		tc := tc
		t.Run(tc.name, func(t *testing.T) {
			t.Parallel()
			got := applyRouteCaps(tc.action, tc.encourageCount, tc.clarifyCount, tc.consecutiveRedirects)
			if got != tc.want {
				t.Fatalf("applyRouteCaps(%q, %d, %d, %d) = %q, want %q",
					tc.action, tc.encourageCount, tc.clarifyCount, tc.consecutiveRedirects, got, tc.want)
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
