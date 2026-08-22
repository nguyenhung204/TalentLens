// Package workflow defines Temporal workflow definitions for the interview platform.
//
// File map (same package; split so phases can grow independently):
//
//	interview_workflow.go     — InterviewWorkflow orchestrator
//	interview_types.go        — signals, WorkflowState, results
//	interview_run.go          — per-execution context + activity options
//	interview_greeting.go     — joined / ready / Q1
//	interview_questioning.go  — answer / command / session-timer loop
//	interview_answer.go       — RouteNextTurn + caps + FOLLOW_UP gate + emit
//	interview_evaluation.go   — media, offline STT, EvaluateSession, complete
//	interview_failure.go      — activity failure + candidate-event wait
//	interview_state.go        — pending answers, overlap append, lookups
//	follow_up_gate.go         — fail-closed FOLLOW_UP / CONFIRM
//	route_policy.go           — encourage/clarify/redirect caps
//
// # Recovery and Checkpoint Semantics
//
// This package leverages Temporal's durable execution model for automatic state
// management, checkpointing, and recovery. Key behaviors:
//
// ## Implicit Checkpoints (Requirement 10.7)
//
// Every activity completion in InterviewWorkflow is automatically checkpointed by
// Temporal's event history. When GenerateQuestion, EvaluateAnswer, or
// GenerateSessionSummary completes, the result is durably persisted. No explicit
// checkpoint calls are needed — Temporal's event sourcing provides this guarantee.
//
// ## Automatic Replay After Restart (Requirement 10.8)
//
// If a worker crashes or restarts mid-workflow:
//   - Temporal retains the workflow's complete event history on its server
//   - When a new worker picks up the workflow, the SDK replays the workflow function
//   - During replay, completed activities return their recorded results instantly
//   - The workflow resumes from exactly where it left off (same phase, same state)
//   - Signal channels (answer submissions, commands) are also replayed faithfully
//
// ## Determinism Requirement
//
// For replay to work correctly, all workflow code must be deterministic:
//   - Use workflow.Now(ctx) instead of time.Now()
//   - Use workflow.Sleep() instead of time.Sleep()
//   - Use workflow.Go() instead of go (goroutines)
//   - Never access external state directly — only through activities
package workflow

import "go.temporal.io/sdk/workflow"

// InterviewWorkflow orchestrates greeting → questioning → evaluation → summary.
// Phase logic lives in interview_*.go so new FSM actions (e.g. FOLLOW_UP) and
// post-session steps can be edited without scrolling a 1k-line function.
func InterviewWorkflow(ctx workflow.Context, input WorkflowInput) (*WorkflowResult, error) {
	r := newInterviewRun(ctx, input)

	if result, err := r.runGreeting(); result != nil || err != nil {
		return result, err
	}
	if result, err := r.runQuestioning(); result != nil || err != nil {
		return result, err
	}
	return r.runCloseout()
}
