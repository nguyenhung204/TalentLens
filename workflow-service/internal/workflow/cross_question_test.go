package workflow

import (
	"strings"
	"testing"
)

// These tests pin the DETERMINISTIC plumbing that lets an idea supplemented at a
// later question get credited back to the question it belongs to:
//   1) overlapHitAdmitted — only explicit, high-confidence overlaps are trusted
//   2) upsertPendingAnswer — a "[from Q4]" excerpt merges into the TARGET
//      question's pending answer (same row, not a new one)
//   3) admitCoveredConcepts — a concept is only credited with verbatim evidence
// The holistic semantic attribution is exercised separately by the live
// eval harness (scripts/eval/eval_cross_question.py).

func TestCrossQuestion_OverlapHitAdmitted(t *testing.T) {
	t.Parallel()
	cases := []struct {
		name string
		hit  OverlapHit
		want bool
	}{
		{"explicit high confidence admitted", OverlapHit{IsExplicit: true, Confidence: 0.90}, true},
		{"explicit at threshold admitted", OverlapHit{IsExplicit: true, Confidence: 0.85}, true},
		{"low confidence rejected", OverlapHit{IsExplicit: true, Confidence: 0.70}, false},
		{"not explicit rejected", OverlapHit{IsExplicit: false, Confidence: 0.99}, false},
	}
	for _, tc := range cases {
		tc := tc
		t.Run(tc.name, func(t *testing.T) {
			t.Parallel()
			if got := overlapHitAdmitted(tc.hit); got != tc.want {
				t.Fatalf("overlapHitAdmitted(%+v) = %v, want %v", tc.hit, got, tc.want)
			}
		})
	}
}

// A supplement spoken at Q4 but credited to Q1 must land in Q1's pending answer,
// preserving the original Q1 text — never creating a duplicate row.
func TestCrossQuestion_PendingAnswerMerge(t *testing.T) {
	t.Parallel()
	pending := []PendingAnswer{
		{QuestionID: "hr-q-1", QuestionText: "Design an idempotent API.", AnswerText: "I'd use POST.", QuestionIndex: 1},
		{QuestionID: "hr-q-4", QuestionText: "Anything to add?", AnswerText: "Going back to the API...", QuestionIndex: 4},
	}
	// Mirrors applyOverlapHits: excerpt spoken at Q4, marked and merged into Q1.
	upsertPendingAnswer(&pending, PendingAnswer{
		QuestionID:    "hr-q-1",
		QuestionText:  "Design an idempotent API.",
		AnswerText:    "[from Q4] use an idempotency key with a client request id so retries are safe",
		QuestionIndex: 1,
	})

	if len(pending) != 2 {
		t.Fatalf("merge must not add a row; got %d rows", len(pending))
	}
	var q1 *PendingAnswer
	for i := range pending {
		if pending[i].QuestionID == "hr-q-1" {
			q1 = &pending[i]
		}
	}
	if q1 == nil {
		t.Fatal("Q1 pending answer missing")
	}
	if !strings.Contains(q1.AnswerText, "I'd use POST.") {
		t.Fatalf("original Q1 text lost: %q", q1.AnswerText)
	}
	if !strings.Contains(q1.AnswerText, "[from Q4]") || !strings.Contains(q1.AnswerText, "idempotency key") {
		t.Fatalf("supplement not merged into Q1: %q", q1.AnswerText)
	}
}

// A concept may only be credited when it is BOTH in the question rubric AND
// spoken verbatim — this is the anti-hallucination gate for cross crediting.
func TestCrossQuestion_AdmitCoveredConcepts(t *testing.T) {
	t.Parallel()
	expected := []string{"idempotency", "retry"}

	// Credited: in rubric + present in the (Q4-spoken) supplement text.
	got := admitCoveredConcepts(expected, []string{"idempotency"}, "we rely on an idempotency key here")
	if len(got) != 1 || !strings.EqualFold(got[0], "idempotency") {
		t.Fatalf("expected idempotency credited, got %v", got)
	}

	// Rejected: proposed concept not spoken in the answer (no evidence).
	if got := admitCoveredConcepts(expected, []string{"idempotency"}, "I am not sure about this one"); len(got) != 0 {
		t.Fatalf("expected no credit without evidence, got %v", got)
	}

	// Rejected: proposed concept not in the question rubric (hallucinated scope).
	if got := admitCoveredConcepts(expected, []string{"blockchain"}, "I love blockchain"); len(got) != 0 {
		t.Fatalf("expected no credit off-rubric, got %v", got)
	}
}
