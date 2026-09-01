package workflow

import "testing"

func TestApplyRouteRelevanceGuard_RejectsLowRelevanceSoftTurnForRubricTopic(t *testing.T) {
	if got := applyRouteRelevanceGuard("clarify", 0.42, []string{"trade-off"}); got != "next" {
		t.Fatalf("low relevance clarify = %q, want next", got)
	}
	if got := applyRouteRelevanceGuard("follow_up", 0.82, []string{"trade-off"}); got != "follow_up" {
		t.Fatalf("high relevance follow_up = %q, want follow_up", got)
	}
	if got := applyRouteRelevanceGuard("clarify", 0, nil); got != "clarify" {
		t.Fatalf("unrubriced clarify = %q, want clarify", got)
	}
}
