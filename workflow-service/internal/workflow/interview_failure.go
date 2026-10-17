package workflow

import (
	"fmt"
	"time"

	"go.temporal.io/sdk/log"
	"go.temporal.io/sdk/temporal"
	"go.temporal.io/sdk/workflow"
)

// handleActivityFailure transitions the workflow to error state and emits a
// workflow_step_failed event via Kafka when an activity fails after all retries.
func handleActivityFailure(
	ctx workflow.Context,
	actCtx workflow.Context,
	state *WorkflowState,
	phase string,
	activityName string,
	actErr error,
) (*WorkflowResult, error) {
	logger := workflow.GetLogger(ctx)

	state.CurrentPhase = PhaseError
	state.ErrorMessage = fmt.Sprintf("activity %s failed in phase %s: %v", activityName, phase, actErr)

	now := workflow.Now(ctx)
	state.CompletedAt = &now

	failedEvent := WorkflowStepFailedEvent{
		WorkflowID:         state.WorkflowID,
		SessionID:          state.SessionID,
		Step:               activityName,
		Phase:              phase,
		Error:              actErr.Error(),
		Timestamp:          now.Format(time.RFC3339),
		CurrentSubPhase:    state.CurrentSubPhase,
		LanguagePreference: state.LanguagePreference,
	}

	emitCtx := workflow.WithActivityOptions(ctx, workflow.ActivityOptions{
		StartToCloseTimeout: 10 * time.Second,
		RetryPolicy: &temporal.RetryPolicy{
			InitialInterval:    500 * time.Millisecond,
			BackoffCoefficient: 2.0,
			MaximumInterval:    5 * time.Second,
			MaximumAttempts:    3,
		},
	})

	if emitErr := workflow.ExecuteActivity(emitCtx, EmitWorkflowStepFailedActivityName, failedEvent).Get(ctx, nil); emitErr != nil {
		logger.Error("Failed to emit workflow_step_failed event", "error", emitErr)
	}

	logger.Error("Workflow transitioned to error state",
		"sessionId", state.SessionID,
		"phase", phase,
		"activity", activityName,
		"error", actErr.Error(),
	)

	result := &WorkflowResult{
		SessionID:    state.SessionID,
		FinalPhase:   PhaseError,
		Questions:    state.Questions,
		Evaluations:  state.Evaluations,
		ErrorMessage: state.ErrorMessage,
		CompletedAt:  now,
	}
	return result, temporal.NewApplicationError(state.ErrorMessage, "InterviewStepFailed")
}

// waitForCandidateEvent blocks until the given candidate event type is received
// or the timeout elapses (fallback so the workflow never hangs forever).
func waitForCandidateEvent(
	ctx workflow.Context,
	ch workflow.ReceiveChannel,
	eventType string,
	timeout time.Duration,
	logger log.Logger,
	sessionID string,
) {
	waitForCandidateEventOr(ctx, ch, eventType, timeout, logger, sessionID, nil, nil)
}

// waitForCandidateEventOr is waitForCandidateEvent with extra selector cases:
// addCases registers them on every iteration and stopped ends the wait early.
// With nil hooks it issues exactly the commands of the original wait, which
// keeps executions recorded before the hooks existed replayable.
func waitForCandidateEventOr(
	ctx workflow.Context,
	ch workflow.ReceiveChannel,
	eventType string,
	timeout time.Duration,
	logger log.Logger,
	sessionID string,
	addCases func(workflow.Selector),
	stopped func() bool,
) {
	timer := workflow.NewTimer(ctx, timeout)
	received := false
	timedOut := false

	for !received && !timedOut && (stopped == nil || !stopped()) {
		selector := workflow.NewSelector(ctx)
		selector.AddReceive(ch, func(c workflow.ReceiveChannel, more bool) {
			var sig CandidateEventSignal
			c.Receive(ctx, &sig)
			if sig.EventType == eventType {
				received = true
				logger.Info("Candidate event received",
					"sessionId", sessionID,
					"eventType", eventType,
				)
			} else {
				logger.Info("Ignoring candidate event",
					"sessionId", sessionID,
					"eventType", sig.EventType,
					"waitingFor", eventType,
				)
			}
		})
		selector.AddFuture(timer, func(f workflow.Future) {
			_ = f.Get(ctx, nil)
			timedOut = true
			logger.Warn("Timed out waiting for candidate event; continuing",
				"sessionId", sessionID,
				"eventType", eventType,
				"timeout", timeout,
			)
		})
		if addCases != nil {
			addCases(selector)
		}
		selector.Select(ctx)
	}
}
