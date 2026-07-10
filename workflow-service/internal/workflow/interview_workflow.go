// Package workflow defines Temporal workflow definitions for the interview platform.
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

import (
	"fmt"
	"time"

	"go.temporal.io/sdk/temporal"
	"go.temporal.io/sdk/workflow"
)

// Signal and channel names used by the InterviewWorkflow.
const (
	// SubmitAnswerSignalName is the signal name for candidate answer submissions.
	SubmitAnswerSignalName = "submit_answer"

	// CommandSignalName is the signal name for workflow commands (skip, end).
	CommandSignalName = "workflow_command"

	// DefaultSessionTimeout is the default maximum duration of an interview session.
	DefaultSessionTimeout = 30 * time.Minute

	// DefaultMaxQuestions is the default maximum number of questions in a session.
	DefaultMaxQuestions = 5
)

// InterviewPhase represents the current phase of an interview workflow.
type InterviewPhase string

const (
	PhaseGreeting    InterviewPhase = "greeting"
	PhaseQuestioning InterviewPhase = "questioning"
	PhaseEvaluation  InterviewPhase = "evaluation"
	PhaseSummary     InterviewPhase = "summary"
	PhaseError       InterviewPhase = "error"
	PhaseCompleted   InterviewPhase = "completed"
)

// WorkflowInput contains the input parameters for starting an interview workflow.
type WorkflowInput struct {
	SessionID string `json:"sessionId"`
	UserID    string `json:"userId"`
	JDID      string `json:"jdId"`
	CVID      string `json:"cvId"`

	// Bilingual interview flow fields
	LanguagePreference string `json:"languagePreference"` // "en" or "vi"
	HasCV              bool   `json:"hasCv"`

	// Optional configuration overrides
	SessionTimeout time.Duration `json:"sessionTimeout,omitempty"`
	MaxQuestions   int           `json:"maxQuestions,omitempty"`
}

// ConversationEntry represents a single turn in the interview conversation history.
type ConversationEntry struct {
	Role string `json:"role"` // "interviewer" or "candidate"
	Text string `json:"text"`
}

// WorkflowState holds the mutable state of an interview workflow execution.
type WorkflowState struct {
	WorkflowID    string             `json:"workflowId"`
	SessionID     string             `json:"sessionId"`
	UserID        string             `json:"userId"`
	JDID          string             `json:"jdId"`
	CVID          string             `json:"cvId"`
	CurrentPhase  InterviewPhase     `json:"currentPhase"`
	QuestionIndex int                `json:"questionIndex"`
	Questions     []QuestionRecord   `json:"questions"`
	Evaluations   []EvaluationRecord `json:"evaluations"`
	StartedAt     time.Time          `json:"startedAt"`
	CompletedAt   *time.Time         `json:"completedAt"`
	ErrorMessage  string             `json:"errorMessage,omitempty"`
	MaxQuestions  int                `json:"maxQuestions"`

	// Bilingual interview flow state
	LanguagePreference  string              `json:"languagePreference"`
	HasCV               bool                `json:"hasCv"`
	CurrentSubPhase     string              `json:"currentSubPhase"` // "cv_discovery", "warm_up", "structured"
	ConversationHistory []ConversationEntry `json:"conversationHistory"`
}

// QuestionRecord stores a generated question within the workflow state.
type QuestionRecord struct {
	QuestionID      string    `json:"questionId"`
	QuestionText    string    `json:"questionText"`
	Text            string    `json:"text"` // Alias for QuestionText (used by state machine tests)
	Topic           string    `json:"topic"`
	DifficultyLevel string    `json:"difficultyLevel"`
	GeneratedAt     time.Time `json:"generatedAt"`
}

// EvaluationRecord stores an evaluation result within the workflow state.
type EvaluationRecord struct {
	QuestionID             string    `json:"questionId"`
	AnswerText             string    `json:"answerText"`
	Score                  float32   `json:"score"`
	Strengths              []string  `json:"strengths"`
	Weaknesses             []string  `json:"weaknesses"`
	ImprovementSuggestions []string  `json:"improvementSuggestions"`
	FollowUpSuggestion     string    `json:"followUpSuggestion,omitempty"`
	Feedback               string    `json:"feedback,omitempty"`
	EvaluatedAt            time.Time `json:"evaluatedAt"`
}

// SubmitAnswerSignal represents a candidate's answer submission signal.
type SubmitAnswerSignal struct {
	QuestionID      string `json:"questionId"`
	AnswerText      string `json:"answerText"`
	AnswerAudioPath string `json:"answerAudioPath,omitempty"`
}

// CommandSignal represents a workflow command signal (skip, end).
type CommandSignal struct {
	Command string `json:"command"` // "skip" or "end"
}

// WorkflowResult is the output of a completed interview workflow.
type WorkflowResult struct {
	SessionID    string             `json:"sessionId"`
	FinalPhase   InterviewPhase     `json:"finalPhase"`
	Questions    []QuestionRecord   `json:"questions"`
	Evaluations  []EvaluationRecord `json:"evaluations"`
	Summary      *SessionSummary    `json:"summary,omitempty"`
	ErrorMessage string             `json:"errorMessage,omitempty"`
	CompletedAt  time.Time          `json:"completedAt"`
}

// SessionSummary contains the final session summary from the AI service.
type SessionSummary struct {
	OverallScore        float32  `json:"overallScore"`
	PerformanceRating   string   `json:"performanceRating"`
	SummaryText         string   `json:"summaryText"`
	Strengths           []string `json:"strengths"`
	AreasForImprovement []string `json:"areasForImprovement"`
	Recommendations     []string `json:"recommendations"`
}

// WorkflowStepFailedEvent is published to Kafka when an activity fails after all retries.
type WorkflowStepFailedEvent struct {
	WorkflowID         string `json:"workflowId"`
	SessionID          string `json:"sessionId"`
	Step               string `json:"step"`
	Phase              string `json:"phase"`
	Error              string `json:"error"`
	Timestamp          string `json:"timestamp"`
	CurrentSubPhase    string `json:"currentSubPhase,omitempty"`    // "cv_discovery", "warm_up", "structured"
	LanguagePreference string `json:"languagePreference,omitempty"` // "en" or "vi"
}

// defaultRetryPolicy returns the configured retry policy for interview workflow activities:
// 3 retries with exponential backoff, configurable maximum interval.
func defaultRetryPolicy() *temporal.RetryPolicy {
	return &temporal.RetryPolicy{
		InitialInterval:    1 * time.Second,
		BackoffCoefficient: 2.0,
		MaximumInterval:    30 * time.Second,
		MaximumAttempts:    3,
	}
}

// InterviewWorkflow is the main Temporal workflow function that orchestrates an
// AI-driven interview session through its phases: greeting → questioning → evaluation → summary.
//
// The workflow uses signal handlers to receive answer submissions and commands (skip, end).
// It uses timer activities for session timeouts and configures retry policies for all activities.
// On activity failure after all retries, it transitions to an error state and emits a
// workflow_step_failed event.
func InterviewWorkflow(ctx workflow.Context, input WorkflowInput) (*WorkflowResult, error) {
	logger := workflow.GetLogger(ctx)
	info := workflow.GetInfo(ctx)

	// Apply configuration defaults
	sessionTimeout := input.SessionTimeout
	if sessionTimeout == 0 {
		sessionTimeout = DefaultSessionTimeout
	}
	maxQuestions := input.MaxQuestions
	if maxQuestions == 0 {
		maxQuestions = DefaultMaxQuestions
	}

	// Apply language preference default (safety fallback)
	languagePreference := input.LanguagePreference
	if languagePreference == "" {
		languagePreference = "en"
	}

	// Initialize workflow state
	state := &WorkflowState{
		WorkflowID:         info.WorkflowExecution.ID,
		SessionID:          input.SessionID,
		UserID:             input.UserID,
		JDID:               input.JDID,
		CVID:               input.CVID,
		CurrentPhase:       PhaseGreeting,
		StartedAt:          workflow.Now(ctx),
		MaxQuestions:       maxQuestions,
		LanguagePreference: languagePreference,
		HasCV:              input.HasCV,
	}

	logger.Info("InterviewWorkflow started",
		"sessionId", input.SessionID,
		"userId", input.UserID,
		"maxQuestions", maxQuestions,
		"sessionTimeout", sessionTimeout,
	)

	// Activity options with retry policy: 3 retries, exponential backoff
	activityOpts := workflow.ActivityOptions{
		StartToCloseTimeout: 30 * time.Second,
		RetryPolicy:         defaultRetryPolicy(),
	}
	actCtx := workflow.WithActivityOptions(ctx, activityOpts)

	// Set up signal channels
	answerCh := workflow.GetSignalChannel(ctx, SubmitAnswerSignalName)
	commandCh := workflow.GetSignalChannel(ctx, CommandSignalName)

	// Set up session timeout using workflow.NewTimer (integrates directly with selectors).
	// This replaces the workflow.Go+Sleep pattern to avoid coroutine blocking issues.
	timerCtx, cancelTimer := workflow.WithCancel(ctx)
	sessionTimer := workflow.NewTimer(timerCtx, sessionTimeout)

	// --- PHASE: Greeting ---
	logger.Info("Entering greeting phase", "sessionId", state.SessionID)

	// Execute greeting activity (generates initial greeting/question)
	var firstQuestion QuestionRecord
	err := workflow.ExecuteActivity(actCtx, GenerateQuestionActivityName, GenerateQuestionInput{
		SessionID:           state.SessionID,
		JDID:                state.JDID,
		CVID:                state.CVID,
		QuestionIndex:       0,
		LanguagePreference:  state.LanguagePreference,
		InterviewPhase:      state.CurrentSubPhase,
		ConversationHistory: state.ConversationHistory,
		HasCV:               state.HasCV,
	}).Get(ctx, &firstQuestion)

	if err != nil {
		logger.Error("Greeting phase failed", "error", err)
		cancelTimer()
		return handleActivityFailure(ctx, actCtx, state, "greeting", "GenerateQuestion", err)
	}

	state.Questions = append(state.Questions, firstQuestion)
	state.QuestionIndex = 1

	// Emit question_generated event to Kafka for WebSocket delivery
	emitQOpts := workflow.ActivityOptions{
		StartToCloseTimeout: 10 * time.Second,
		RetryPolicy: &temporal.RetryPolicy{
			MaximumAttempts: 3,
		},
	}
	emitQCtx := workflow.WithActivityOptions(ctx, emitQOpts)
	_ = workflow.ExecuteActivity(emitQCtx, EmitQuestionGeneratedActivityName, EmitQuestionGeneratedInput{
		SessionID:          state.SessionID,
		UserID:             state.UserID,
		QuestionID:         firstQuestion.QuestionID,
		QuestionText:       firstQuestion.QuestionText,
		Topic:              firstQuestion.Topic,
		CurrentSubPhase:    state.CurrentSubPhase,
		LanguagePreference: state.LanguagePreference,
	}).Get(ctx, nil)

	// --- PHASE: Questioning ---
	state.CurrentPhase = PhaseQuestioning
	logger.Info("Entering questioning phase", "sessionId", state.SessionID)

	// Main questioning loop: receive answers, evaluate, generate next question
	questioningDone := false
	for !questioningDone {
		// Use selector to wait for signals or timeout
		selector := workflow.NewSelector(ctx)

		// Handle answer submission signal
		selector.AddReceive(answerCh, func(c workflow.ReceiveChannel, more bool) {
			var signal SubmitAnswerSignal
			c.Receive(ctx, &signal)

			logger.Info("Answer received",
				"sessionId", state.SessionID,
				"questionId", signal.QuestionID,
				"questionIndex", state.QuestionIndex,
			)

			// --- PHASE: Evaluation (per answer) ---
			state.CurrentPhase = PhaseEvaluation
			logger.Info("Entering evaluation phase", "sessionId", state.SessionID, "questionIndex", state.QuestionIndex)

			var evaluation EvaluationRecord
			evalErr := workflow.ExecuteActivity(actCtx, EvaluateAnswerActivityName, EvaluateAnswerInput{
				SessionID:          state.SessionID,
				QuestionID:         signal.QuestionID,
				QuestionText:       getQuestionText(state, signal.QuestionID),
				AnswerText:         signal.AnswerText,
				JDID:               state.JDID,
				LanguagePreference: state.LanguagePreference,
			}).Get(ctx, &evaluation)

			if evalErr != nil {
				logger.Error("Evaluation activity failed", "error", evalErr)
				result, _ := handleActivityFailure(ctx, actCtx, state, "evaluation", "EvaluateAnswer", evalErr)
				// Set state to error and exit loop
				state.CurrentPhase = PhaseError
				state.ErrorMessage = result.ErrorMessage
				questioningDone = true
				return
			}

			evaluation.QuestionID = signal.QuestionID
			evaluation.AnswerText = signal.AnswerText
			state.Evaluations = append(state.Evaluations, evaluation)

			// Emit evaluation_completed event to Kafka for real-time WebSocket delivery
			emitEvalOpts := workflow.ActivityOptions{
				StartToCloseTimeout: 10 * time.Second,
				RetryPolicy: &temporal.RetryPolicy{
					MaximumAttempts: 3,
				},
			}
			emitEvalCtx := workflow.WithActivityOptions(ctx, emitEvalOpts)
			_ = workflow.ExecuteActivity(emitEvalCtx, EmitEvaluationCompletedActivityName, EmitEvaluationCompletedInput{
				SessionID:              state.SessionID,
				QuestionID:             signal.QuestionID,
				QuestionIndex:          state.QuestionIndex - 1,
				Score:                  evaluation.Score,
				Strengths:              evaluation.Strengths,
				Weaknesses:             evaluation.Weaknesses,
				ImprovementSuggestions: evaluation.ImprovementSuggestions,
				FollowUpSuggestion:     evaluation.FollowUpSuggestion,
				LanguagePreference:     state.LanguagePreference,
			}).Get(ctx, nil)

			// Check if max questions reached
			if state.QuestionIndex >= state.MaxQuestions {
				questioningDone = true
				return
			}

			// Generate next question
			state.CurrentPhase = PhaseQuestioning
			var nextQuestion QuestionRecord
			genErr := workflow.ExecuteActivity(actCtx, GenerateQuestionActivityName, GenerateQuestionInput{
				SessionID:           state.SessionID,
				JDID:                state.JDID,
				CVID:                state.CVID,
				QuestionIndex:       state.QuestionIndex,
				LanguagePreference:  state.LanguagePreference,
				InterviewPhase:      state.CurrentSubPhase,
				ConversationHistory: state.ConversationHistory,
				HasCV:               state.HasCV,
			}).Get(ctx, &nextQuestion)

			if genErr != nil {
				logger.Error("Question generation failed", "error", genErr)
				result, _ := handleActivityFailure(ctx, actCtx, state, "questioning", "GenerateQuestion", genErr)
				state.CurrentPhase = PhaseError
				state.ErrorMessage = result.ErrorMessage
				questioningDone = true
				return
			}

			state.Questions = append(state.Questions, nextQuestion)
			state.QuestionIndex++
		})

		// Handle command signal (skip, end)
		selector.AddReceive(commandCh, func(c workflow.ReceiveChannel, more bool) {
			var signal CommandSignal
			c.Receive(ctx, &signal)

			logger.Info("Command received",
				"sessionId", state.SessionID,
				"command", signal.Command,
			)

			switch signal.Command {
			case "end":
				questioningDone = true
			case "skip":
				// Skip current question and generate next
				if state.QuestionIndex >= state.MaxQuestions {
					questioningDone = true
					return
				}

				var nextQuestion QuestionRecord
				genErr := workflow.ExecuteActivity(actCtx, GenerateQuestionActivityName, GenerateQuestionInput{
					SessionID:           state.SessionID,
					JDID:                state.JDID,
					CVID:                state.CVID,
					QuestionIndex:       state.QuestionIndex,
					LanguagePreference:  state.LanguagePreference,
					InterviewPhase:      state.CurrentSubPhase,
					ConversationHistory: state.ConversationHistory,
					HasCV:               state.HasCV,
				}).Get(ctx, &nextQuestion)

				if genErr != nil {
					logger.Error("Question generation on skip failed", "error", genErr)
					result, _ := handleActivityFailure(ctx, actCtx, state, "questioning", "GenerateQuestion", genErr)
					state.CurrentPhase = PhaseError
					state.ErrorMessage = result.ErrorMessage
					questioningDone = true
					return
				}

				state.Questions = append(state.Questions, nextQuestion)
				state.QuestionIndex++
			}
		})

		// Handle session timeout
		selector.AddFuture(sessionTimer, func(f workflow.Future) {
			err := f.Get(ctx, nil)
			if err == nil {
				// Timer fired (not cancelled)
				logger.Warn("Session timeout reached", "sessionId", state.SessionID, "timeout", sessionTimeout)
				questioningDone = true
			}
			// If err != nil, timer was cancelled — ignore
		})

		selector.Select(ctx)

		// Check if we're in error state after handling a signal
		if state.CurrentPhase == PhaseError {
			break
		}
	}

	// Cancel the timer if it hasn't fired yet
	cancelTimer()

	// If in error state, return error result
	if state.CurrentPhase == PhaseError {
		now := workflow.Now(ctx)
		state.CompletedAt = &now
		return &WorkflowResult{
			SessionID:    state.SessionID,
			FinalPhase:   PhaseError,
			Questions:    state.Questions,
			Evaluations:  state.Evaluations,
			ErrorMessage: state.ErrorMessage,
			CompletedAt:  now,
		}, nil
	}

	// --- PHASE: Summary ---
	state.CurrentPhase = PhaseSummary
	logger.Info("Entering summary phase", "sessionId", state.SessionID, "questionsAnswered", len(state.Evaluations))

	var summary SessionSummary
	err = workflow.ExecuteActivity(actCtx, GenerateSessionSummaryActivityName, GenerateSessionSummaryInput{
		SessionID:          state.SessionID,
		Evaluations:        state.Evaluations,
		Questions:          state.Questions,
		LanguagePreference: state.LanguagePreference,
	}).Get(ctx, &summary)

	if err != nil {
		logger.Error("Summary generation failed", "error", err)
		return handleActivityFailure(ctx, actCtx, state, "summary", "GenerateSessionSummary", err)
	}

	// --- PHASE: Completed ---
	state.CurrentPhase = PhaseCompleted
	now := workflow.Now(ctx)
	state.CompletedAt = &now

	// Emit session.completed event to Kafka with full session summary
	emitOpts := workflow.ActivityOptions{
		StartToCloseTimeout: 10 * time.Second,
		RetryPolicy: &temporal.RetryPolicy{
			InitialInterval:    500 * time.Millisecond,
			BackoffCoefficient: 2.0,
			MaximumInterval:    5 * time.Second,
			MaximumAttempts:    3,
		},
	}
	emitCtx := workflow.WithActivityOptions(ctx, emitOpts)

	// Build scores from evaluations
	scores := make([]ScoreEntry, 0, len(state.Evaluations))
	for _, eval := range state.Evaluations {
		scores = append(scores, ScoreEntry{
			QuestionID: eval.QuestionID,
			Score:      eval.Score,
		})
	}

	emitInput := EmitSessionCompletedInput{
		SessionID:          state.SessionID,
		Summary:            &summary,
		Scores:             scores,
		CurrentSubPhase:    state.CurrentSubPhase,
		LanguagePreference: state.LanguagePreference,
	}

	emitErr := workflow.ExecuteActivity(emitCtx, EmitSessionCompletedActivityName, emitInput).Get(ctx, nil)
	if emitErr != nil {
		logger.Error("Failed to emit session.completed event", "error", emitErr)
		// Continue despite emission failure - the workflow completed successfully
	}

	logger.Info("InterviewWorkflow completed",
		"sessionId", state.SessionID,
		"questionsAsked", len(state.Questions),
		"questionsEvaluated", len(state.Evaluations),
		"overallScore", summary.OverallScore,
	)

	return &WorkflowResult{
		SessionID:   state.SessionID,
		FinalPhase:  PhaseCompleted,
		Questions:   state.Questions,
		Evaluations: state.Evaluations,
		Summary:     &summary,
		CompletedAt: now,
	}, nil
}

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

	// Emit workflow_step_failed event via Kafka (fire-and-forget activity)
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

	// Use a short-lived activity context for the error event emission
	// We use a separate retry policy for event emission (best-effort)
	emitOpts := workflow.ActivityOptions{
		StartToCloseTimeout: 10 * time.Second,
		RetryPolicy: &temporal.RetryPolicy{
			InitialInterval:    500 * time.Millisecond,
			BackoffCoefficient: 2.0,
			MaximumInterval:    5 * time.Second,
			MaximumAttempts:    3,
		},
	}
	emitCtx := workflow.WithActivityOptions(ctx, emitOpts)

	// Fire-and-forget: emit the workflow_step_failed event
	emitErr := workflow.ExecuteActivity(emitCtx, EmitWorkflowStepFailedActivityName, failedEvent).Get(ctx, nil)
	if emitErr != nil {
		logger.Error("Failed to emit workflow_step_failed event", "error", emitErr)
		// Continue despite emission failure - the workflow is already in error state
	}

	logger.Error("Workflow transitioned to error state",
		"sessionId", state.SessionID,
		"phase", phase,
		"activity", activityName,
		"error", actErr.Error(),
	)

	return &WorkflowResult{
		SessionID:    state.SessionID,
		FinalPhase:   PhaseError,
		Questions:    state.Questions,
		Evaluations:  state.Evaluations,
		ErrorMessage: state.ErrorMessage,
		CompletedAt:  now,
	}, nil
}

// getQuestionText looks up the question text by ID from the workflow state.
func getQuestionText(state *WorkflowState, questionID string) string {
	for _, q := range state.Questions {
		if q.QuestionID == questionID {
			return q.QuestionText
		}
	}
	return ""
}
