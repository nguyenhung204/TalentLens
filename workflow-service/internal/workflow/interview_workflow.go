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
	"strings"
	"time"

	"go.temporal.io/sdk/log"
	"go.temporal.io/sdk/temporal"
	"go.temporal.io/sdk/workflow"
)

// Signal and channel names used by the InterviewWorkflow.
const (
	// SubmitAnswerSignalName is the signal name for candidate answer submissions.
	SubmitAnswerSignalName = "submit_answer"

	// CommandSignalName is the signal name for workflow commands (skip, end).
	CommandSignalName = "workflow_command"

	// MediaReadySignalName is sent when client finalizes media manifest.
	MediaReadySignalName = "media_ready"

	// OfflineReadySignalName is sent when offline STT write-back finished for all QA audio.
	OfflineReadySignalName = "stt_offline_ready"

	// CandidateEventSignalName is sent when the candidate joins the room or is ready.
	CandidateEventSignalName = "candidate_event"

	// CandidateJoinedTimeout is how long greeting waits for the candidate to join the room.
	CandidateJoinedTimeout = 2 * time.Minute

	// CandidateReadyTimeout is how long greeting waits for the candidate to click ready.
	CandidateReadyTimeout = 5 * time.Minute

	// OfflineSTTTimeout is how long to wait for offline write-back before evaluating with best text.
	OfflineSTTTimeout = 2 * time.Minute

	// DefaultSessionTimeout is the default maximum duration of an interview session.
	DefaultSessionTimeout = 30 * time.Minute

	// DefaultMaxQuestions is the default maximum number of questions in a session.
	DefaultMaxQuestions = 5
)

// InterviewPhase represents the current phase of an interview workflow.
type InterviewPhase string

const (
	PhaseGreeting       InterviewPhase = "greeting"
	PhaseQuestioning    InterviewPhase = "questioning"
	PhaseEvaluation     InterviewPhase = "evaluation"
	PhaseAwaitingMedia  InterviewPhase = "awaiting_media"
	PhaseSummary        InterviewPhase = "summary"
	PhaseError          InterviewPhase = "error"
	PhaseCompleted      InterviewPhase = "completed"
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
	PendingAnswers      []PendingAnswer     `json:"pendingAnswers"`

	// Soft-turn caps (mutated only in the workflow; activity receives read-only hints).
	EncourageCount       int `json:"encourageCount"`
	ClarifyCount         int `json:"clarifyCount"`
	ConsecutiveRedirects int `json:"consecutiveRedirects"`
}

// QuestionRecord stores a generated question within the workflow state.
type QuestionRecord struct {
	QuestionID       string    `json:"questionId"`
	QuestionText     string    `json:"questionText"`
	Text             string    `json:"text"` // Alias for QuestionText (used by state machine tests)
	AnswerText       string    `json:"answerText,omitempty"`
	Topic            string    `json:"topic"`
	DifficultyLevel  string    `json:"difficultyLevel"`
	ExpectedConcepts []string  `json:"expectedConcepts,omitempty"`
	GeneratedAt      time.Time `json:"generatedAt"`
}

// EvaluationRecord stores an evaluation result within the workflow state.
type EvaluationRecord struct {
	QuestionID             string         `json:"questionId"`
	AnswerText             string         `json:"answerText"`
	Score                  float32        `json:"score"`
	Strengths              []string       `json:"strengths"`
	Weaknesses             []string       `json:"weaknesses"`
	ImprovementSuggestions []string       `json:"improvementSuggestions"`
	FollowUpSuggestion     string         `json:"followUpSuggestion,omitempty"`
	AnswerSummary          string         `json:"answerSummary,omitempty"`
	ExpectedAnswerFit      string         `json:"expectedAnswerFit,omitempty"`
	SemanticMatch          map[string]any `json:"semanticMatch,omitempty"`
	Feedback               string         `json:"feedback,omitempty"`
	EvaluatedAt            time.Time      `json:"evaluatedAt"`
}

// SubmitAnswerSignal represents a candidate's answer submission signal.
type SubmitAnswerSignal struct {
	QuestionID        string `json:"questionId"`
	AnswerText        string `json:"answerText"`
	AnswerAudioPath   string `json:"answerAudioPath,omitempty"`
	AnswerDurationMs  int64  `json:"answerDurationMs,omitempty"`
}

// CommandSignal represents a workflow command signal (skip, end).
type CommandSignal struct {
	Command string `json:"command"` // "skip" or "end"
}

// MediaReadySignal indicates client finalized camera/screen uploads.
type MediaReadySignal struct {
	Revision int `json:"revision"`
}

// OfflineReadySignal indicates offline STT write-back completed for session QA audio.
type OfflineReadySignal struct {
	SessionID string `json:"sessionId,omitempty"`
}

// CandidateEventSignal is sent when the candidate joins the interview room
// or confirms they are ready to begin after the greeting.
type CandidateEventSignal struct {
	EventType string `json:"eventType"` // "joined" or "ready"
}

// PendingAnswer stores an answer awaiting deferred batch evaluation.
type PendingAnswer struct {
	QuestionID      string `json:"questionId"`
	QuestionText    string `json:"questionText"`
	AnswerText      string `json:"answerText"`
	AnswerAudioPath string `json:"answerAudioPath,omitempty"`
	QuestionIndex   int    `json:"questionIndex"`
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
		CurrentSubPhase:    openingSubPhase(maxQuestions, input.HasCV),
	}

	logger.Info("InterviewWorkflow started",
		"sessionId", input.SessionID,
		"userId", input.UserID,
		"maxQuestions", maxQuestions,
		"sessionTimeout", sessionTimeout,
		"hasCv", input.HasCV,
		"openingSubPhase", state.CurrentSubPhase,
	)

	// Activity options with retry policy: 3 retries, exponential backoff
	activityOpts := workflow.ActivityOptions{
		StartToCloseTimeout: 45 * time.Second,
		RetryPolicy:         defaultRetryPolicy(),
	}
	actCtx := workflow.WithActivityOptions(ctx, activityOpts)

	// Offline scoring/summary — tolerate slower LLM without failing the session.
	evalOpts := workflow.ActivityOptions{
		StartToCloseTimeout: 120 * time.Second,
		RetryPolicy:         defaultRetryPolicy(),
	}
	evalCtx := workflow.WithActivityOptions(ctx, evalOpts)

	// Set up signal channels
	answerCh := workflow.GetSignalChannel(ctx, SubmitAnswerSignalName)
	commandCh := workflow.GetSignalChannel(ctx, CommandSignalName)
	mediaReadyCh := workflow.GetSignalChannel(ctx, MediaReadySignalName)
	offlineReadyCh := workflow.GetSignalChannel(ctx, OfflineReadySignalName)
	candidateEventCh := workflow.GetSignalChannel(ctx, CandidateEventSignalName)

	// Set up session timeout using workflow.NewTimer (integrates directly with selectors).
	// This replaces the workflow.Go+Sleep pattern to avoid coroutine blocking issues.
	timerCtx, cancelTimer := workflow.WithCancel(ctx)
	sessionTimer := workflow.NewTimer(timerCtx, sessionTimeout)

	emitQOpts := workflow.ActivityOptions{
		StartToCloseTimeout: 10 * time.Second,
		RetryPolicy: &temporal.RetryPolicy{
			MaximumAttempts: 3,
		},
	}
	emitQCtx := workflow.WithActivityOptions(ctx, emitQOpts)

	// --- PHASE: Greeting ---
	logger.Info("Entering greeting phase", "sessionId", state.SessionID)

	// Prefetch greeting while the candidate unlocks audio / shares screen.
	// Emit only after "joined" so TTS is not lost before the client is ready.
	// Previously we waited for joined THEN called the LLM — that left a silent
	// gap after Start that made candidates wonder what to do next.
	greetingFuture := workflow.ExecuteActivity(actCtx, GenerateQuestionActivityName, GenerateQuestionInput{
		SessionID:           state.SessionID,
		JDID:                state.JDID,
		CVID:                state.CVID,
		QuestionIndex:       0,
		LanguagePreference:  state.LanguagePreference,
		InterviewPhase:      state.CurrentSubPhase,
		ConversationHistory: state.ConversationHistory,
		HasCV:               state.HasCV,
		IsGreeting:          true,
	})

	waitForCandidateEvent(ctx, candidateEventCh, "joined", CandidateJoinedTimeout, logger, state.SessionID)

	var greeting QuestionRecord
	err := greetingFuture.Get(ctx, &greeting)

	if err != nil {
		logger.Error("Greeting phase failed", "error", err)
		cancelTimer()
		return handleActivityFailure(ctx, actCtx, state, "greeting", "GenerateQuestion", err)
	}

	// Emit greeting for WebSocket + TTS delivery. Greeting is not counted toward MaxQuestions.
	_ = workflow.ExecuteActivity(emitQCtx, EmitQuestionGeneratedActivityName, EmitQuestionGeneratedInput{
		SessionID:          state.SessionID,
		UserID:             state.UserID,
		QuestionID:         greeting.QuestionID,
		QuestionText:       greeting.QuestionText,
		Topic:              "greeting",
		CurrentSubPhase:    state.CurrentSubPhase,
		LanguagePreference: state.LanguagePreference,
	}).Get(ctx, nil)

	// Wait for candidate to confirm ready (UI button) before asking Q1.
	waitForCandidateEvent(ctx, candidateEventCh, "ready", CandidateReadyTimeout, logger, state.SessionID)

	// First real interview question (index 1). Greeting used index 0.
	var firstQuestion QuestionRecord
	err = workflow.ExecuteActivity(actCtx, GenerateQuestionActivityName, GenerateQuestionInput{
		SessionID:           state.SessionID,
		JDID:                state.JDID,
		CVID:                state.CVID,
		QuestionIndex:       1,
		LanguagePreference:  state.LanguagePreference,
		InterviewPhase:      state.CurrentSubPhase,
		ConversationHistory: state.ConversationHistory,
		HasCV:               state.HasCV,
		IsGreeting:          false,
	}).Get(ctx, &firstQuestion)

	if err != nil {
		logger.Error("First question generation failed", "error", err)
		cancelTimer()
		return handleActivityFailure(ctx, actCtx, state, "questioning", "GenerateQuestion", err)
	}

	state.Questions = append(state.Questions, firstQuestion)
	state.QuestionIndex = 1
	state.ConversationHistory = append(state.ConversationHistory, ConversationEntry{
		Role: "interviewer",
		Text: firstQuestion.QuestionText,
	})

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

		// Handle answer submission signal (including empty answer / no_answer)
		selector.AddReceive(answerCh, func(c workflow.ReceiveChannel, more bool) {
			var signal SubmitAnswerSignal
			c.Receive(ctx, &signal)

			logger.Info("Answer received",
				"sessionId", state.SessionID,
				"questionId", signal.QuestionID,
				"questionIndex", state.QuestionIndex,
				"answerLen", len(signal.AnswerText),
			)

			currentQuestionText := getQuestionText(state, signal.QuestionID)
			if currentQuestionText == "" && len(state.Questions) > 0 {
				currentQuestionText = state.Questions[len(state.Questions)-1].QuestionText
			}
			var expectedConcepts []string
			if len(state.Questions) > 0 {
				expectedConcepts = state.Questions[len(state.Questions)-1].ExpectedConcepts
			}
			answerWordCount := countWords(signal.AnswerText)
			answerDurationMs := signal.AnswerDurationMs
			if answerDurationMs < 0 {
				answerDurationMs = 0
			}

			state.ConversationHistory = append(state.ConversationHistory, ConversationEntry{
				Role: "candidate",
				Text: signal.AnswerText,
			})

			// Only persist non-empty answers for deferred batch evaluation.
			// Soft-turn IDs (encourage/clarify) and gateway DB UUIDs map to the
			// current main question so evaluations join questions by id.
			if strings.TrimSpace(signal.AnswerText) != "" {
				pendingQID := signal.QuestionID
				if len(state.Questions) > 0 {
					pendingQID = state.Questions[len(state.Questions)-1].QuestionID
				}
				upsertPendingAnswer(&state.PendingAnswers, PendingAnswer{
					QuestionID:      pendingQID,
					QuestionText:    currentQuestionText,
					AnswerText:      signal.AnswerText,
					AnswerAudioPath: signal.AnswerAudioPath,
					QuestionIndex:   state.QuestionIndex,
				})
			}

			var route RouteNextTurnResult
			routeErr := workflow.ExecuteActivity(actCtx, RouteNextTurnActivityName, RouteNextTurnInput{
				SessionID:              state.SessionID,
				LanguagePreference:     state.LanguagePreference,
				CurrentQuestionText:    currentQuestionText,
				AnswerText:             signal.AnswerText,
				ConversationHistory:    state.ConversationHistory,
				EncourageCount:         state.EncourageCount,
				ClarifyCount:           state.ClarifyCount,
				ConsecutiveRedirects:   state.ConsecutiveRedirects,
				JDID:                   state.JDID,
				CVID:                   state.CVID,
				ExpectedConcepts:       expectedConcepts,
			}).Get(ctx, &route)
			if routeErr != nil {
				logger.Warn("RouteNextTurn activity failed; forcing next", "error", routeErr)
				route = RouteNextTurnResult{
					Action:     "next",
					SpokenText: routeFallbackSpoken(state.LanguagePreference),
					Reason:     "workflow_activity_error",
				}
			}

			action := applyRouteCaps(
				route.Action,
				state.EncourageCount,
				state.ClarifyCount,
				state.ConsecutiveRedirects,
				answerWordCount,
				answerDurationMs,
				state.LanguagePreference,
			)
			spoken := resolveSpokenAfterCaps(
				route.Action,
				action,
				route.SpokenText,
				state.LanguagePreference,
			)
			// Second consecutive redirect → force next with HR boundary phrase.
			if action == "next" && strings.EqualFold(strings.TrimSpace(route.Action), "redirect") {
				logger.Info("[slo] redirect_cap_forced_next",
					"sessionId", state.SessionID,
					"questionId", signal.QuestionID,
					"consecutiveRedirects", state.ConsecutiveRedirects,
					"routeAction", route.Action,
					"reason", route.Reason,
				)
			}

			logger.Info("[slo] route_next_turn",
				"sessionId", state.SessionID,
				"questionId", signal.QuestionID,
				"routeAction", route.Action,
				"appliedAction", action,
				"encourageCount", state.EncourageCount,
				"clarifyCount", state.ClarifyCount,
				"clarifyDepthNext", state.ClarifyCount+1,
				"answerWords", answerWordCount,
				"answerDurationMs", answerDurationMs,
				"consecutiveRedirects", state.ConsecutiveRedirects,
				"reason", route.Reason,
			)

			switch action {
			case "wait":
				// Keep listening on the same question after one silent encourage.
				return
			case "encourage":
				state.EncourageCount++
				state.ConsecutiveRedirects = 0
				state.ConversationHistory = append(state.ConversationHistory, ConversationEntry{
					Role: "interviewer",
					Text: spoken,
				})
				softID := fmt.Sprintf("%s-encourage-%d", signal.QuestionID, state.EncourageCount)
				_ = workflow.ExecuteActivity(emitQCtx, EmitQuestionGeneratedActivityName, EmitQuestionGeneratedInput{
					SessionID:          state.SessionID,
					UserID:             state.UserID,
					QuestionID:         softID,
					QuestionText:       spoken,
					Topic:              "encourage",
					CurrentSubPhase:    state.CurrentSubPhase,
					LanguagePreference: state.LanguagePreference,
				}).Get(ctx, nil)
				return

			case "clarify":
				state.ClarifyCount++
				state.ConsecutiveRedirects = 0
				state.ConversationHistory = append(state.ConversationHistory, ConversationEntry{
					Role: "interviewer",
					Text: spoken,
				})
				softID := fmt.Sprintf("%s-clarify-%d", signal.QuestionID, state.ClarifyCount)
				_ = workflow.ExecuteActivity(emitQCtx, EmitQuestionGeneratedActivityName, EmitQuestionGeneratedInput{
					SessionID:          state.SessionID,
					UserID:             state.UserID,
					QuestionID:         softID,
					QuestionText:       spoken,
					Topic:              "clarify",
					CurrentSubPhase:    state.CurrentSubPhase,
					LanguagePreference: state.LanguagePreference,
				}).Get(ctx, nil)
				return

			case "redirect":
				state.ConsecutiveRedirects++
				logger.Info("[slo] redirect_soft_turn",
					"sessionId", state.SessionID,
					"questionId", signal.QuestionID,
					"consecutiveRedirects", state.ConsecutiveRedirects,
				)
				state.ConversationHistory = append(state.ConversationHistory, ConversationEntry{
					Role: "interviewer",
					Text: spoken,
				})
				softID := fmt.Sprintf("%s-redirect-%d", signal.QuestionID, state.ConsecutiveRedirects)
				_ = workflow.ExecuteActivity(emitQCtx, EmitQuestionGeneratedActivityName, EmitQuestionGeneratedInput{
					SessionID:          state.SessionID,
					UserID:             state.UserID,
					QuestionID:         softID,
					QuestionText:       spoken,
					Topic:              "redirect",
					CurrentSubPhase:    state.CurrentSubPhase,
					LanguagePreference: state.LanguagePreference,
				}).Get(ctx, nil)
				return

			default:
				// Reset soft-turn caps when advancing to the next main question
				state.EncourageCount = 0
				state.ClarifyCount = 0
				state.ConsecutiveRedirects = 0

				if state.QuestionIndex >= state.MaxQuestions {
					closing := closingSpoken(state.LanguagePreference)
					_ = workflow.ExecuteActivity(emitQCtx, EmitQuestionGeneratedActivityName, EmitQuestionGeneratedInput{
						SessionID:          state.SessionID,
						UserID:             state.UserID,
						QuestionID:         fmt.Sprintf("%s-closing", signal.QuestionID),
						QuestionText:       closing,
						Topic:              "closing",
						CurrentSubPhase:    state.CurrentSubPhase,
						LanguagePreference: state.LanguagePreference,
					}).Get(ctx, nil)
					questioningDone = true
					return
				}

				nextIndex := state.QuestionIndex + 1
				state.CurrentPhase = PhaseQuestioning
				state.CurrentSubPhase = subPhaseForQuestionIndex(
					nextIndex, state.MaxQuestions, state.HasCV,
				)
				var nextQuestion QuestionRecord
				genErr := workflow.ExecuteActivity(actCtx, GenerateQuestionActivityName, GenerateQuestionInput{
					SessionID:           state.SessionID,
					JDID:                state.JDID,
					CVID:                state.CVID,
					QuestionIndex:       nextIndex,
					LanguagePreference:  state.LanguagePreference,
					InterviewPhase:      state.CurrentSubPhase,
					ConversationHistory: state.ConversationHistory,
					HasCV:               state.HasCV,
					IsGreeting:          false,
				}).Get(ctx, &nextQuestion)

				if genErr != nil {
					logger.Error("Question generation failed", "error", genErr)
					result, _ := handleActivityFailure(ctx, actCtx, state, "questioning", "GenerateQuestion", genErr)
					state.CurrentPhase = PhaseError
					state.ErrorMessage = result.ErrorMessage
					questioningDone = true
					return
				}

				// Prepend LLM acknowledge into the next main question for a single TTS turn.
				emitText := nextQuestion.QuestionText
				if spoken != "" {
					emitText = prependAcknowledge(spoken, nextQuestion.QuestionText)
					nextQuestion.QuestionText = emitText
				}

				state.Questions = append(state.Questions, nextQuestion)
				state.QuestionIndex = nextIndex
				state.ConversationHistory = append(state.ConversationHistory, ConversationEntry{
					Role: "interviewer",
					Text: emitText,
				})

				_ = workflow.ExecuteActivity(emitQCtx, EmitQuestionGeneratedActivityName, EmitQuestionGeneratedInput{
					SessionID:          state.SessionID,
					UserID:             state.UserID,
					QuestionID:         nextQuestion.QuestionID,
					QuestionText:       emitText,
					Topic:              nextQuestion.Topic,
					CurrentSubPhase:    state.CurrentSubPhase,
					LanguagePreference: state.LanguagePreference,
				}).Get(ctx, nil)
			}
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

				nextIndex := state.QuestionIndex + 1
				state.CurrentSubPhase = subPhaseForQuestionIndex(
					nextIndex, state.MaxQuestions, state.HasCV,
				)
				var nextQuestion QuestionRecord
				genErr := workflow.ExecuteActivity(actCtx, GenerateQuestionActivityName, GenerateQuestionInput{
					SessionID:           state.SessionID,
					JDID:                state.JDID,
					CVID:                state.CVID,
					QuestionIndex:       nextIndex,
					LanguagePreference:  state.LanguagePreference,
					InterviewPhase:      state.CurrentSubPhase,
					ConversationHistory: state.ConversationHistory,
					HasCV:               state.HasCV,
					IsGreeting:          false,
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
				state.QuestionIndex = nextIndex

				_ = workflow.ExecuteActivity(emitQCtx, EmitQuestionGeneratedActivityName, EmitQuestionGeneratedInput{
					SessionID:          state.SessionID,
					UserID:             state.UserID,
					QuestionID:         nextQuestion.QuestionID,
					QuestionText:       nextQuestion.QuestionText,
					Topic:              nextQuestion.Topic,
					CurrentSubPhase:    state.CurrentSubPhase,
					LanguagePreference: state.LanguagePreference,
				}).Get(ctx, nil)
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

	// If in error state, return FAILED (not a successful complete).
	if state.CurrentPhase == PhaseError {
		now := workflow.Now(ctx)
		state.CompletedAt = &now
		msg := state.ErrorMessage
		if msg == "" {
			msg = "interview workflow aborted"
		}
		return &WorkflowResult{
			SessionID:    state.SessionID,
			FinalPhase:   PhaseError,
			Questions:    state.Questions,
			Evaluations:  state.Evaluations,
			ErrorMessage: msg,
			CompletedAt:  now,
		}, temporal.NewApplicationError(msg, "InterviewStepFailed")
	}

	// --- PHASE: Awaiting media ---
	state.CurrentPhase = PhaseAwaitingMedia
	logger.Info("Awaiting media manifest", "sessionId", state.SessionID)

	mediaTimeout := workflow.NewTimer(ctx, 15*time.Minute)
	mediaReceived := false
	for !mediaReceived {
		selector := workflow.NewSelector(ctx)
		selector.AddReceive(mediaReadyCh, func(c workflow.ReceiveChannel, more bool) {
			var sig MediaReadySignal
			c.Receive(ctx, &sig)
			logger.Info("Media ready signal received", "sessionId", state.SessionID, "revision", sig.Revision)
			mediaReceived = true
		})
		selector.AddFuture(mediaTimeout, func(f workflow.Future) {
			err := f.Get(ctx, nil)
			if err == nil {
				logger.Warn("Media ready timeout — proceeding with evaluation", "sessionId", state.SessionID)
				mediaReceived = true
			}
		})
		selector.Select(ctx)
	}

	// --- PHASE: Await offline STT write-back (anti-zombie 2m) ---
	// Live PendingAnswers still hold live STT; refresh from DB before batch eval.
	logger.Info("Awaiting offline STT write-back", "sessionId", state.SessionID)
	offlineDone := false
	checkOpts := workflow.ActivityOptions{
		StartToCloseTimeout: 15 * time.Second,
		RetryPolicy:         defaultRetryPolicy(),
	}
	checkCtx := workflow.WithActivityOptions(ctx, checkOpts)
	var offlineStatus OfflineReadyStatus
	if checkErr := workflow.ExecuteActivity(checkCtx, CheckOfflineReadyActivityName, CheckOfflineReadyInput{
		SessionID: state.SessionID,
	}).Get(ctx, &offlineStatus); checkErr != nil {
		logger.Warn("CheckOfflineReady failed — will wait on signal/timer", "error", checkErr)
	} else if offlineStatus.Ready {
		logger.Info("Offline STT already ready", "sessionId", state.SessionID,
			"withAudio", offlineStatus.WithAudio, "decided", offlineStatus.Decided)
		offlineDone = true
	}

	offlineTimeout := workflow.NewTimer(ctx, OfflineSTTTimeout)
	for !offlineDone {
		selector := workflow.NewSelector(ctx)
		selector.AddReceive(offlineReadyCh, func(c workflow.ReceiveChannel, more bool) {
			var sig OfflineReadySignal
			c.Receive(ctx, &sig)
			logger.Info("Offline STT ready signal received", "sessionId", state.SessionID)
			// Re-verify — early mid-interview signals may be stale.
			var status OfflineReadyStatus
			if err := workflow.ExecuteActivity(checkCtx, CheckOfflineReadyActivityName, CheckOfflineReadyInput{
				SessionID: state.SessionID,
			}).Get(ctx, &status); err != nil {
				logger.Warn("CheckOfflineReady after signal failed", "error", err)
				return
			}
			if status.Ready {
				offlineDone = true
			} else {
				logger.Info("Ignoring stale offline ready signal",
					"withAudio", status.WithAudio, "decided", status.Decided)
			}
		})
		selector.AddFuture(offlineTimeout, func(f workflow.Future) {
			err := f.Get(ctx, nil)
			if err == nil {
				logger.Warn("Offline STT timeout — evaluating with best available text",
					"sessionId", state.SessionID)
				offlineDone = true
			}
		})
		selector.Select(ctx)
	}

	var synced []PendingAnswer
	if syncErr := workflow.ExecuteActivity(checkCtx, SyncPendingAnswersActivityName, SyncPendingAnswersInput{
		SessionID: state.SessionID,
		Pending:   state.PendingAnswers,
	}).Get(ctx, &synced); syncErr != nil {
		logger.Warn("SyncPendingAnswers failed — using in-memory live text", "error", syncErr)
	} else if len(synced) > 0 {
		state.PendingAnswers = synced
		logger.Info("Synced pending answers from DB", "count", len(synced))
	}

	// --- PHASE: Batch evaluation (post-interview) ---
	state.CurrentPhase = PhaseEvaluation
	logger.Info("Batch evaluating answers", "sessionId", state.SessionID, "count", len(state.PendingAnswers))

	type evalSlot struct {
		pending PendingAnswer
		future  workflow.Future
	}
	slots := make([]evalSlot, 0, len(state.PendingAnswers))
	for _, pending := range state.PendingAnswers {
		slots = append(slots, evalSlot{
			pending: pending,
			future: workflow.ExecuteActivity(evalCtx, EvaluateAnswerActivityName, EvaluateAnswerInput{
				SessionID:          state.SessionID,
				QuestionID:         pending.QuestionID,
				QuestionText:       pending.QuestionText,
				AnswerText:         pending.AnswerText,
				JDID:               state.JDID,
				LanguagePreference: state.LanguagePreference,
				QuestionIndex:      pending.QuestionIndex,
			}),
		})
	}

	for _, slot := range slots {
		var evaluation EvaluationRecord
		evalErr := slot.future.Get(ctx, &evaluation)
		if evalErr != nil {
			logger.Error("Batch evaluation failed", "error", evalErr, "questionId", slot.pending.QuestionID)
			return handleActivityFailure(ctx, evalCtx, state, "evaluation", "EvaluateAnswer", evalErr)
		}

		evaluation.QuestionID = slot.pending.QuestionID
		evaluation.AnswerText = slot.pending.AnswerText
		state.Evaluations = append(state.Evaluations, evaluation)
	}

	// --- PHASE: Summary ---
	state.CurrentPhase = PhaseSummary
	logger.Info("Entering summary phase", "sessionId", state.SessionID, "questionsAnswered", len(state.Evaluations))

	var summary SessionSummary
	err = workflow.ExecuteActivity(evalCtx, GenerateSessionSummaryActivityName, GenerateSessionSummaryInput{
		SessionID:          state.SessionID,
		Evaluations:        state.Evaluations,
		Questions:          state.Questions,
		LanguagePreference: state.LanguagePreference,
	}).Get(ctx, &summary)

	if err != nil {
		logger.Error("Summary generation failed", "error", err)
		return handleActivityFailure(ctx, evalCtx, state, "summary", "GenerateSessionSummary", err)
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

	// Build scores from evaluations (include answer text for persistence / HR review).
	scores := make([]ScoreEntry, 0, len(state.Evaluations))
	for _, eval := range state.Evaluations {
		qIndex := questionIndexForID(state.Questions, state.PendingAnswers, eval.QuestionID)
		qText := getQuestionText(state, eval.QuestionID)
		if qText == "" {
			qText = getQuestionTextByID(state.Questions, eval.QuestionID)
		}
		scores = append(scores, ScoreEntry{
			QuestionID:    eval.QuestionID,
			QuestionIndex: qIndex,
			QuestionText:  qText,
			AnswerText:    eval.AnswerText,
			Score:         eval.Score,
			Feedback: map[string]interface{}{
				"strengths":              eval.Strengths,
				"weaknesses":             eval.Weaknesses,
				"improvementSuggestions": eval.ImprovementSuggestions,
				"followUpSuggestion":     eval.FollowUpSuggestion,
				"answer_summary":         eval.AnswerSummary,
				"expected_answer_fit":    eval.ExpectedAnswerFit,
				"semantic_match":         eval.SemanticMatch,
			},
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

	questionsWithAnswers := attachAnswersToQuestions(state.Questions, state.Evaluations)

	return &WorkflowResult{
		SessionID:   state.SessionID,
		FinalPhase:  PhaseCompleted,
		Questions:   questionsWithAnswers,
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

	result := &WorkflowResult{
		SessionID:    state.SessionID,
		FinalPhase:   PhaseError,
		Questions:    state.Questions,
		Evaluations:  state.Evaluations,
		ErrorMessage: state.ErrorMessage,
		CompletedAt:  now,
	}
	// Return ApplicationError so Temporal records FAILED (not COMPLETED). That
	// enables WorkflowIDReusePolicyAllowDuplicateFailedOnly and makes ops
	// distinguish infra aborts from successful interviews.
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
	timer := workflow.NewTimer(ctx, timeout)
	received := false
	timedOut := false

	for !received && !timedOut {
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
		selector.Select(ctx)
	}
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

// upsertPendingAnswer appends soft-turn / follow-up text under the same main
// question id so deferred evaluation sees the full candidate answer.
func upsertPendingAnswer(pending *[]PendingAnswer, a PendingAnswer) {
	incoming := strings.TrimSpace(a.AnswerText)
	for i := range *pending {
		if (*pending)[i].QuestionID != a.QuestionID {
			continue
		}
		prev := strings.TrimSpace((*pending)[i].AnswerText)
		switch {
		case incoming == "":
			// Keep previous text; still refresh audio path / index metadata.
		case prev == "":
			(*pending)[i].AnswerText = incoming
		case prev == incoming || strings.HasSuffix(prev, "\n"+incoming):
			// Idempotent retry of the same segment.
		default:
			(*pending)[i].AnswerText = prev + "\n" + incoming
		}
		if a.AnswerAudioPath != "" {
			(*pending)[i].AnswerAudioPath = a.AnswerAudioPath
		}
		if a.QuestionText != "" {
			(*pending)[i].QuestionText = a.QuestionText
		}
		if a.QuestionIndex != 0 {
			(*pending)[i].QuestionIndex = a.QuestionIndex
		}
		return
	}
	if incoming != "" {
		a.AnswerText = incoming
	}
	*pending = append(*pending, a)
}

// attachAnswersToQuestions copies candidate answers onto question records for
// the workflow result (Temporal UI / debugging).
func attachAnswersToQuestions(questions []QuestionRecord, evals []EvaluationRecord) []QuestionRecord {
	byID := make(map[string]string, len(evals))
	for _, e := range evals {
		byID[e.QuestionID] = e.AnswerText
	}
	out := make([]QuestionRecord, len(questions))
	copy(out, questions)
	for i := range out {
		if out[i].Text == "" {
			out[i].Text = out[i].QuestionText
		}
		if a, ok := byID[out[i].QuestionID]; ok {
			out[i].AnswerText = a
		}
	}
	return out
}

func questionIndexForID(questions []QuestionRecord, pending []PendingAnswer, questionID string) int {
	for _, p := range pending {
		if p.QuestionID == questionID && p.QuestionIndex > 0 {
			return p.QuestionIndex
		}
	}
	// hr-q-N → N; otherwise 1-based position among main questions.
	mainIdx := 0
	for _, q := range questions {
		if q.Topic == "greeting" || q.Topic == "encourage" || q.Topic == "clarify" || q.Topic == "redirect" || q.Topic == "acknowledge" {
			continue
		}
		mainIdx++
		if q.QuestionID == questionID {
			return mainIdx
		}
	}
	return mainIdx
}
