package workflow

import "testing"

func TestDiscoveryBudget(t *testing.T) {
	cases := []struct {
		name         string
		maxQuestions int
		hasCV        bool
		want         int
	}{
		{"cv five questions", 5, true, 2},
		{"no cv five questions", 5, false, 1},
		{"cv three questions clamped to half", 3, true, 1},
		{"no cv three questions", 3, false, 1},
		{"two questions too short", 2, true, 0},
		{"one question too short", 1, false, 0},
		{"zero questions", 0, true, 0},
		{"cv ten questions stays at two", 10, true, 2},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			if got := discoveryBudget(tc.maxQuestions, tc.hasCV); got != tc.want {
				t.Fatalf("discoveryBudget(%d, %v) = %d, want %d",
					tc.maxQuestions, tc.hasCV, got, tc.want)
			}
		})
	}
}

func TestSubPhaseForQuestionIndex(t *testing.T) {
	cases := []struct {
		name          string
		questionIndex int
		maxQuestions  int
		hasCV         bool
		want          string
	}{
		{"greeting is structured", 0, 5, true, SubPhaseStructured},
		{"negative index is structured", -1, 5, true, SubPhaseStructured},
		{"cv q1 discovery", 1, 5, true, SubPhaseCVDiscovery},
		{"cv q2 discovery", 2, 5, true, SubPhaseCVDiscovery},
		{"cv q3 structured", 3, 5, true, SubPhaseStructured},
		{"cv q5 structured", 5, 5, true, SubPhaseStructured},
		{"no cv q1 warm up", 1, 5, false, SubPhaseWarmUp},
		{"no cv q2 structured", 2, 5, false, SubPhaseStructured},
		{"short interview q1 structured", 1, 2, true, SubPhaseStructured},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			got := subPhaseForQuestionIndex(tc.questionIndex, tc.maxQuestions, tc.hasCV)
			if got != tc.want {
				t.Fatalf("subPhaseForQuestionIndex(%d, %d, %v) = %q, want %q",
					tc.questionIndex, tc.maxQuestions, tc.hasCV, got, tc.want)
			}
		})
	}
}

// The AI service recomputes the phase with InterviewFlowManager.determine_phase.
// The discovery budget must stay strictly below the Python bounds
// (CV_DISCOVERY_MAX_QUESTIONS=4, WARM_UP_MAX_QUESTIONS=3), otherwise Python
// would force structured while the workflow still claims discovery.
func TestDiscoveryBudgetStaysWithinAIServiceBounds(t *testing.T) {
	const pythonCVDiscoveryMax = 4
	const pythonWarmUpMax = 3
	for maxQ := 0; maxQ <= 20; maxQ++ {
		for _, hasCV := range []bool{true, false} {
			budget := discoveryBudget(maxQ, hasCV)
			limit := pythonWarmUpMax
			if hasCV {
				limit = pythonCVDiscoveryMax
			}
			if budget >= limit {
				t.Fatalf("discoveryBudget(%d, %v) = %d must stay below AI service bound %d",
					maxQ, hasCV, budget, limit)
			}
			if budget < 0 {
				t.Fatalf("discoveryBudget(%d, %v) = %d must not be negative", maxQ, hasCV, budget)
			}
		}
	}
}

func TestOpeningSubPhase(t *testing.T) {
	if got := openingSubPhase(5, true); got != SubPhaseCVDiscovery {
		t.Fatalf("openingSubPhase(5, true) = %q, want %q", got, SubPhaseCVDiscovery)
	}
	if got := openingSubPhase(5, false); got != SubPhaseWarmUp {
		t.Fatalf("openingSubPhase(5, false) = %q, want %q", got, SubPhaseWarmUp)
	}
	if got := openingSubPhase(2, true); got != SubPhaseStructured {
		t.Fatalf("openingSubPhase(2, true) = %q, want %q", got, SubPhaseStructured)
	}
}
