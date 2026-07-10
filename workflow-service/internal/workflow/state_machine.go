package workflow

import "fmt"

// phaseOrder defines the valid forward progression sequence.
// Each phase maps to its ordinal position in the sequence.
var phaseOrder = map[InterviewPhase]int{
	PhaseGreeting:    0,
	PhaseQuestioning: 1,
	PhaseEvaluation:  2,
	PhaseSummary:     3,
}

// AllPhases returns all valid non-error phases in order.
func AllPhases() []InterviewPhase {
	return []InterviewPhase{
		PhaseGreeting,
		PhaseQuestioning,
		PhaseEvaluation,
		PhaseSummary,
	}
}

// TransitionError represents an invalid state transition attempt.
type TransitionError struct {
	From    InterviewPhase
	To      InterviewPhase
	Message string
}

func (e *TransitionError) Error() string {
	return fmt.Sprintf("invalid transition from %s to %s: %s", e.From, e.To, e.Message)
}

// IsValidTransition checks whether transitioning from the current phase to
// the target phase is allowed. Valid transitions are:
// - Forward by exactly one step: greeting→questioning→evaluation→summary
// - Any state → error (on failure)
// Invalid transitions are:
// - Backward transitions (e.g., evaluation→greeting)
// - Skipping phases (e.g., greeting→evaluation)
// - Transitions from error to any state
// - Transitions from summary or completed (terminal states)
func IsValidTransition(from, to InterviewPhase) bool {
	// Any state can transition to error (except error itself to avoid loops)
	if to == PhaseError && from != PhaseError {
		return true
	}

	// Error is a terminal state; no transitions out of error
	if from == PhaseError {
		return false
	}

	// Summary is a terminal state; no transitions out of summary
	if from == PhaseSummary {
		return false
	}

	// Completed is a terminal state
	if from == PhaseCompleted {
		return false
	}

	fromOrder, fromOk := phaseOrder[from]
	toOrder, toOk := phaseOrder[to]

	// Invalid phase values
	if !fromOk || !toOk {
		return false
	}

	// Only allow forward by exactly one step (no skipping)
	return toOrder == fromOrder+1
}

// NewWorkflowState creates a new WorkflowState initialized at the greeting phase.
func NewWorkflowState(workflowID, sessionID, userID, jdID, cvID string) *WorkflowState {
	return &WorkflowState{
		WorkflowID:   workflowID,
		SessionID:    sessionID,
		UserID:       userID,
		JDID:         jdID,
		CVID:         cvID,
		CurrentPhase: PhaseGreeting,
		Questions:    make([]QuestionRecord, 0),
		Evaluations:  make([]EvaluationRecord, 0),
	}
}

// Transition attempts to move the workflow state to the given target phase.
// Returns a TransitionError if the transition is not valid.
func (ws *WorkflowState) Transition(target InterviewPhase) error {
	if !IsValidTransition(ws.CurrentPhase, target) {
		return &TransitionError{
			From:    ws.CurrentPhase,
			To:      target,
			Message: "transition not allowed",
		}
	}
	ws.CurrentPhase = target
	return nil
}

// TransitionToError transitions the workflow to the error phase and sets the error message.
// Returns an error only if the workflow is already in the error state.
func (ws *WorkflowState) TransitionToError(errMsg string) error {
	if ws.CurrentPhase == PhaseError {
		return &TransitionError{
			From:    PhaseError,
			To:      PhaseError,
			Message: "already in error state",
		}
	}
	ws.CurrentPhase = PhaseError
	ws.ErrorMessage = errMsg
	return nil
}
