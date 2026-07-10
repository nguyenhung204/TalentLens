package workflow

import (
	"testing"
	"time"

	"pgregory.net/rapid"
)

// **Validates: Requirements 10.2**
// Property 14: Workflow State Machine Transition Validity
// For any interview workflow, state transitions SHALL only follow valid paths:
// greeting → questioning → evaluation → summary (forward), or any state → error (on failure).
// No transition SHALL move backward in the phase sequence, and no transition SHALL skip intermediate phases.

// --- Custom rapid generators ---

// genPhase generates a random valid InterviewPhase (non-error).
func genPhase() *rapid.Generator[InterviewPhase] {
	return rapid.Custom[InterviewPhase](func(t *rapid.T) InterviewPhase {
		phases := AllPhases()
		idx := rapid.IntRange(0, len(phases)-1).Draw(t, "phaseIndex")
		return phases[idx]
	})
}

// genAnyPhase generates any InterviewPhase including error.
func genAnyPhase() *rapid.Generator[InterviewPhase] {
	return rapid.Custom[InterviewPhase](func(t *rapid.T) InterviewPhase {
		allPhases := []InterviewPhase{PhaseGreeting, PhaseQuestioning, PhaseEvaluation, PhaseSummary, PhaseError}
		idx := rapid.IntRange(0, len(allPhases)-1).Draw(t, "phaseIndex")
		return allPhases[idx]
	})
}

// genQuestionRecord generates a QuestionRecord with realistic data.
func genQuestionRecord() *rapid.Generator[QuestionRecord] {
	return rapid.Custom[QuestionRecord](func(t *rapid.T) QuestionRecord {
		text := rapid.StringMatching(`[A-Za-z ]{10,100}`).Draw(t, "text")
		return QuestionRecord{
			QuestionID:   rapid.StringMatching(`q-[a-z0-9]{8}`).Draw(t, "questionID"),
			QuestionText: text,
			Text:         text,
			GeneratedAt:  time.Now().Add(-time.Duration(rapid.IntRange(0, 3600).Draw(t, "secondsAgo")) * time.Second),
		}
	})
}

// genEvaluationRecord generates an EvaluationRecord with realistic data.
func genEvaluationRecord() *rapid.Generator[EvaluationRecord] {
	return rapid.Custom[EvaluationRecord](func(t *rapid.T) EvaluationRecord {
		return EvaluationRecord{
			QuestionID:  rapid.StringMatching(`q-[a-z0-9]{8}`).Draw(t, "questionID"),
			Score:       float32(rapid.IntRange(0, 100).Draw(t, "score")) / 10.0,
			Feedback:    rapid.StringMatching(`[A-Za-z ]{10,50}`).Draw(t, "feedback"),
			EvaluatedAt: time.Now().Add(-time.Duration(rapid.IntRange(0, 3600).Draw(t, "secondsAgo")) * time.Second),
		}
	})
}

// genWorkflowState generates a complete WorkflowState with nested questions and evaluations.
func genWorkflowState() *rapid.Generator[*WorkflowState] {
	return rapid.Custom[*WorkflowState](func(t *rapid.T) *WorkflowState {
		phase := genPhase().Draw(t, "currentPhase")
		numQuestions := rapid.IntRange(0, 5).Draw(t, "numQuestions")
		numEvals := rapid.IntRange(0, numQuestions).Draw(t, "numEvals")

		questions := make([]QuestionRecord, numQuestions)
		for i := 0; i < numQuestions; i++ {
			questions[i] = genQuestionRecord().Draw(t, "question")
		}

		evaluations := make([]EvaluationRecord, numEvals)
		for i := 0; i < numEvals; i++ {
			evaluations[i] = genEvaluationRecord().Draw(t, "evaluation")
		}

		ws := &WorkflowState{
			WorkflowID:    rapid.StringMatching(`wf-[a-z0-9]{8}`).Draw(t, "workflowID"),
			SessionID:     rapid.StringMatching(`sess-[a-z0-9]{8}`).Draw(t, "sessionID"),
			UserID:        rapid.StringMatching(`usr-[a-z0-9]{8}`).Draw(t, "userID"),
			JDID:          rapid.StringMatching(`jd-[a-z0-9]{8}`).Draw(t, "jdID"),
			CVID:          rapid.StringMatching(`cv-[a-z0-9]{8}`).Draw(t, "cvID"),
			CurrentPhase:  phase,
			QuestionIndex: rapid.IntRange(0, 10).Draw(t, "questionIndex"),
			Questions:     questions,
			Evaluations:   evaluations,
			StartedAt:     time.Now().Add(-time.Duration(rapid.IntRange(0, 7200).Draw(t, "startedSecsAgo")) * time.Second),
		}

		if phase == PhaseSummary {
			now := time.Now()
			ws.CompletedAt = &now
		}

		return ws
	})
}

// genTransitionSequence generates a sequence of phases representing attempted transitions.
func genTransitionSequence() *rapid.Generator[[]InterviewPhase] {
	return rapid.Custom[[]InterviewPhase](func(t *rapid.T) []InterviewPhase {
		length := rapid.IntRange(1, 10).Draw(t, "seqLength")
		seq := make([]InterviewPhase, length)
		for i := 0; i < length; i++ {
			seq[i] = genAnyPhase().Draw(t, "transition")
		}
		return seq
	})
}

// --- Property tests ---

func TestProperty_ForwardTransitionsSucceed(t *testing.T) {
	// Property: All valid forward transitions (greeting→questioning→evaluation→summary)
	// must succeed without error.
	rapid.Check(t, func(t *rapid.T) {
		ws := genWorkflowState().Draw(t, "state")

		currentOrder, ok := phaseOrder[ws.CurrentPhase]
		if !ok {
			return // Skip if somehow got an invalid phase
		}

		// The next valid forward phase
		phases := AllPhases()
		if currentOrder >= len(phases)-1 {
			return // Already at summary, no forward transition possible
		}
		nextPhase := phases[currentOrder+1]

		err := ws.Transition(nextPhase)
		if err != nil {
			t.Fatalf("forward transition from %s to %s should succeed but got error: %v",
				ws.CurrentPhase, nextPhase, err)
		}

		// After transition, state should be the target phase
		if ws.CurrentPhase != nextPhase {
			t.Fatalf("after transition, expected phase %s but got %s", nextPhase, ws.CurrentPhase)
		}
	})
}

func TestProperty_BackwardTransitionsFail(t *testing.T) {
	// Property: No transition SHALL move backward in the phase sequence.
	rapid.Check(t, func(t *rapid.T) {
		ws := genWorkflowState().Draw(t, "state")

		currentOrder, ok := phaseOrder[ws.CurrentPhase]
		if !ok || currentOrder == 0 {
			return // Skip if at greeting (no backward phase exists)
		}

		// Pick a phase that is earlier in the sequence
		backwardIdx := rapid.IntRange(0, currentOrder-1).Draw(t, "backwardIdx")
		backwardPhase := AllPhases()[backwardIdx]

		err := ws.Transition(backwardPhase)
		if err == nil {
			t.Fatalf("backward transition from %s to %s should fail but succeeded",
				ws.CurrentPhase, backwardPhase)
		}
	})
}

func TestProperty_SkippingPhasesFails(t *testing.T) {
	// Property: No transition SHALL skip intermediate phases.
	rapid.Check(t, func(t *rapid.T) {
		ws := genWorkflowState().Draw(t, "state")

		currentOrder, ok := phaseOrder[ws.CurrentPhase]
		if !ok {
			return
		}

		phases := AllPhases()
		// A skipping transition is one that jumps more than 1 step forward
		// This requires currentOrder to be at most len-3 (to skip at least one phase)
		if currentOrder >= len(phases)-2 {
			return // Not enough phases ahead to skip
		}

		// Pick a phase that is at least 2 steps forward
		skipIdx := rapid.IntRange(currentOrder+2, len(phases)-1).Draw(t, "skipIdx")
		skipPhase := phases[skipIdx]

		err := ws.Transition(skipPhase)
		if err == nil {
			t.Fatalf("skipping transition from %s to %s (skipping intermediate phases) should fail but succeeded",
				ws.CurrentPhase, skipPhase)
		}
	})
}

func TestProperty_AnyStateToErrorAlwaysValid(t *testing.T) {
	// Property: Any state → error (on failure) is always valid.
	rapid.Check(t, func(t *rapid.T) {
		ws := genWorkflowState().Draw(t, "state")

		// Non-error states should always be able to transition to error
		if ws.CurrentPhase == PhaseError {
			return // Skip error states (already covered by error terminal test)
		}

		errMsg := rapid.StringMatching(`[a-zA-Z ]{5,30}`).Draw(t, "errorMessage")
		err := ws.TransitionToError(errMsg)
		if err != nil {
			t.Fatalf("transition from %s to error should always succeed but got: %v",
				ws.CurrentPhase, err)
		}

		if ws.CurrentPhase != PhaseError {
			t.Fatalf("after error transition, expected phase 'error' but got %s", ws.CurrentPhase)
		}

		if ws.ErrorMessage != errMsg {
			t.Fatalf("error message not set correctly: expected %q, got %q", errMsg, ws.ErrorMessage)
		}
	})
}

func TestProperty_ErrorIsTerminalState(t *testing.T) {
	// Property: Error is a terminal state - no transitions out of error are valid.
	rapid.Check(t, func(t *rapid.T) {
		ws := genWorkflowState().Draw(t, "state")
		// Force into error state
		ws.CurrentPhase = PhaseError

		targetPhase := genAnyPhase().Draw(t, "targetPhase")

		err := ws.Transition(targetPhase)
		if err == nil {
			t.Fatalf("transition from error to %s should fail but succeeded", targetPhase)
		}
	})
}

func TestProperty_TransitionSequenceOnlyValidForward(t *testing.T) {
	// Property: For any arbitrary sequence of transitions applied to a fresh workflow,
	// the state machine only advances through valid forward paths.
	rapid.Check(t, func(t *rapid.T) {
		ws := NewWorkflowState("wf-test", "sess-test", "usr-test", "jd-test", "cv-test")
		seq := genTransitionSequence().Draw(t, "transitions")

		for _, target := range seq {
			prevPhase := ws.CurrentPhase
			err := ws.Transition(target)

			if err == nil {
				// Transition succeeded - verify it was a valid one
				if target == PhaseError {
					// any→error is always valid (from non-error)
					if prevPhase == PhaseError {
						t.Fatalf("transition from error to error should not succeed")
					}
				} else {
					// Must be exactly one step forward
					prevOrder := phaseOrder[prevPhase]
					newOrder := phaseOrder[target]
					if newOrder != prevOrder+1 {
						t.Fatalf("non-error transition succeeded but was not exactly one step forward: %s (order %d) → %s (order %d)",
							prevPhase, prevOrder, target, newOrder)
					}
				}
			} else {
				// Transition failed - state must be unchanged
				if ws.CurrentPhase != prevPhase {
					t.Fatalf("failed transition should not change state, but phase changed from %s to %s",
						prevPhase, ws.CurrentPhase)
				}
			}
		}
	})
}

func TestProperty_SummaryIsTerminalState(t *testing.T) {
	// Property: Summary is a terminal state for non-error transitions.
	rapid.Check(t, func(t *rapid.T) {
		ws := genWorkflowState().Draw(t, "state")
		ws.CurrentPhase = PhaseSummary

		// Any non-error phase should fail
		targetPhase := genPhase().Draw(t, "targetPhase")
		err := ws.Transition(targetPhase)
		if err == nil && targetPhase != PhaseError {
			t.Fatalf("transition from summary to %s should fail but succeeded", targetPhase)
		}
	})
}
