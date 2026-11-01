package workflow

import (
	"testing"
	"time"
)

func TestSessionDurationSeconds(t *testing.T) {
	start := time.Date(2026, 1, 1, 10, 0, 0, 0, time.UTC)
	cases := []struct {
		name string
		s, c time.Time
		want int
	}{
		{"normal", start, start.Add(90*time.Second + 900*time.Millisecond), 90},
		{"zero start", time.Time{}, start, 0},
		{"completed before start", start, start.Add(-time.Second), 0},
	}
	for _, tc := range cases {
		if got := sessionDurationSeconds(tc.s, tc.c); got != tc.want {
			t.Errorf("%s: got %d want %d", tc.name, got, tc.want)
		}
	}
}

func TestEvaluationFeedbackText(t *testing.T) {
	if got := evaluationFeedbackText(EvaluationRecord{Feedback: " explicit "}); got != "explicit" {
		t.Errorf("explicit: %q", got)
	}
	got := evaluationFeedbackText(EvaluationRecord{
		Strengths:              []string{"", "Clear"},
		Weaknesses:             []string{"Shallow"},
		ImprovementSuggestions: []string{"Add metrics"},
	})
	if got != "Clear Shallow Add metrics" {
		t.Errorf("fallback: %q", got)
	}
	if got := evaluationFeedbackText(EvaluationRecord{}); got != "" {
		t.Errorf("empty: %q", got)
	}
}
