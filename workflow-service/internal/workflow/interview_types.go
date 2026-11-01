package workflow

import "time"

// Signal and channel names used by the InterviewWorkflow.
const (
	SubmitAnswerSignalName   = "submit_answer"
	CommandSignalName        = "workflow_command"
	MediaReadySignalName     = "media_ready"
	OfflineReadySignalName   = "stt_offline_ready"
	CandidateEventSignalName = "candidate_event"

	CandidateJoinedTimeout = 2 * time.Minute
	CandidateReadyTimeout  = 5 * time.Minute
	OfflineSTTTimeout      = 2 * time.Minute
	OfflineSTTPollInterval = 30 * time.Second
	DefaultSessionTimeout  = 30 * time.Minute
	DefaultMaxQuestions    = 5
	mediaReadyTimeout      = 15 * time.Minute
)

// MaxInterviewQuestions caps the prescribed questions of one session; with
// DefaultSessionTimeout it keeps an interview within 30 minutes.
const MaxInterviewQuestions = 15

// InterviewPhase represents the current phase of an interview workflow.
type InterviewPhase string

const (
	PhaseGreeting      InterviewPhase = "greeting"
	PhaseQuestioning   InterviewPhase = "questioning"
	PhaseEvaluation    InterviewPhase = "evaluation"
	PhaseAwaitingMedia InterviewPhase = "awaiting_media"
	PhaseSummary       InterviewPhase = "summary"
	PhaseError         InterviewPhase = "error"
	PhaseCompleted     InterviewPhase = "completed"
)

// WorkflowInput contains the input parameters for starting an interview workflow.
type WorkflowInput struct {
	SessionID string `json:"sessionId"`
	UserID    string `json:"userId"`
	JDID      string `json:"jdId"`
	CVID      string `json:"cvId"`

	LanguagePreference string `json:"languagePreference"` // "en" or "vi"
	HasCV              bool   `json:"hasCv"`

	SessionTimeout time.Duration `json:"sessionTimeout,omitempty"`
	MaxQuestions   int           `json:"maxQuestions,omitempty"`
}

// ConversationEntry represents a single turn in the interview conversation history.
type ConversationEntry struct {
	Role       string  `json:"role"` // "interviewer" or "candidate"
	Text       string  `json:"text"`
	Source     string  `json:"source,omitempty"`
	Confidence float32 `json:"confidence,omitempty"`
}

// WorkflowState holds the mutable state of an interview workflow execution.
type WorkflowState struct {
	WorkflowID    string         `json:"workflowId"`
	SessionID     string         `json:"sessionId"`
	UserID        string         `json:"userId"`
	JDID          string         `json:"jdId"`
	CVID          string         `json:"cvId"`
	CurrentPhase  InterviewPhase `json:"currentPhase"`
	QuestionIndex int            `json:"questionIndex"`
	// TurnSequence and ActiveTurnID are Temporal-owned. A response can mutate
	// this workflow only when its turnId matches ActiveTurnID.
	TurnSequence int                `json:"turnSequence"`
	ActiveTurnID string             `json:"activeTurnId"`
	Questions    []QuestionRecord   `json:"questions"`
	Evaluations  []EvaluationRecord `json:"evaluations"`
	StartedAt    time.Time          `json:"startedAt"`
	CompletedAt  *time.Time         `json:"completedAt"`
	ErrorMessage string             `json:"errorMessage,omitempty"`
	MaxQuestions int                `json:"maxQuestions"`

	LanguagePreference  string              `json:"languagePreference"`
	HasCV               bool                `json:"hasCv"`
	CurrentSubPhase     string              `json:"currentSubPhase"` // "cv_discovery", "warm_up", "structured"
	ConversationHistory []ConversationEntry `json:"conversationHistory"`
	PendingAnswers      []PendingAnswer     `json:"pendingAnswers"`
	// ActiveSoftPrompt is the soft turn the candidate is replying to, if any.
	ActiveSoftPrompt *SoftPrompt `json:"activeSoftPrompt,omitempty"`

	EncourageCount       int `json:"encourageCount"`
	ClarifyCount         int `json:"clarifyCount"`
	ConsecutiveRedirects int `json:"consecutiveRedirects"`
	// MetaCount tracks interaction (meta) turns on the current main question so
	// a candidate cannot stall or fish for hints indefinitely. Reset on advance.
	MetaCount int `json:"metaCount"`
	// RepeatCount / HoldCount track spoken "repeat the question" and "give me
	// a moment" requests on the current main question (voice-intent fast
	// path). SilenceHoldUntil pauses the silence ladder after a hold request.
	// All three reset when the interview advances to the next main question.
	RepeatCount      int       `json:"repeatCount,omitempty"`
	HoldCount        int       `json:"holdCount,omitempty"`
	SilenceHoldUntil time.Time `json:"silenceHoldUntil,omitempty"`

	FollowUpDepth     int      `json:"followUpDepth"`
	MaxFollowUpDepth  int      `json:"maxFollowUpDepth"`
	ExploredTopics    []string `json:"exploredTopics,omitempty"`
	ConceptsCovered   []string `json:"conceptsCovered,omitempty"`
	LastFollowUpTopic string   `json:"lastFollowUpTopic,omitempty"`

	PendingConfirmTopic      string  `json:"pendingConfirmTopic,omitempty"`
	PendingConfirmEvidence   string  `json:"pendingConfirmEvidence,omitempty"`
	PendingConfirmConfidence float32 `json:"pendingConfirmConfidence,omitempty"`
	PendingConfirmCount      int     `json:"pendingConfirmCount,omitempty"`
	PendingConfirmExplicit   bool    `json:"pendingConfirmExplicit,omitempty"`
	PendingConfirmValue      string  `json:"pendingConfirmValue,omitempty"`
	// ProcessedSubmissionIDs makes submit_answer idempotent across gRPC and
	// frontend retries. It is reconstructed deterministically during replay.
	ProcessedSubmissionIDs map[string]struct{} `json:"-"`
}

// isFinalQuestion returns true if the current question index is the last main question.
// QuestionIndex is 1-based (Q1 = 1, Q2 = 2), so the final question has index >= MaxQuestions.
func (s *WorkflowState) isFinalQuestion() bool {
	return s.MaxQuestions > 0 && s.QuestionIndex >= s.MaxQuestions
}

// QuestionRecord stores a generated question within the workflow state.
type QuestionRecord struct {
	QuestionID       string    `json:"questionId"`
	QuestionText     string    `json:"questionText"`
	Text             string    `json:"text"` // Alias for QuestionText (used by state machine tests)
	// PlainText is the question without the spoken bridge prepended to
	// QuestionText; a spoken "repeat the question" replays this.
	PlainText string `json:"plainText,omitempty"`
	AnswerText       string    `json:"answerText,omitempty"`
	Topic            string    `json:"topic"`
	DifficultyLevel  string    `json:"difficultyLevel"`
	ExpectedConcepts []string  `json:"expectedConcepts,omitempty"`
	GeneratedAt      time.Time `json:"generatedAt"`
	QuestionIndex    int       `json:"questionIndex,omitempty"`
}

// EvaluationRecord stores an evaluation result within the workflow state.
type EvaluationRecord struct {
	QuestionID             string         `json:"questionId"`
	QuestionIndex          int            `json:"questionIndex,omitempty"`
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
	QuestionID            string  `json:"questionId"`
	TurnID                string  `json:"turnId"`
	SubmissionID          string  `json:"submissionId,omitempty"`
	AnswerText            string  `json:"answerText"`
	AnswerAudioPath       string  `json:"answerAudioPath,omitempty"`
	AnswerDurationMs      int64   `json:"answerDurationMs,omitempty"`
	ConversationalContext string  `json:"conversationalContext,omitempty"`
	ContextSource         string  `json:"contextSource,omitempty"`
	ContextConfidence     float32 `json:"contextConfidence,omitempty"`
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
	// Exchanges records each reply with the prompt it answered (main question
	// or a clarify / follow-up / encourage turn) in conversation order.
	Exchanges []AnswerExchange `json:"exchanges,omitempty"`
}

// AnswerExchange is one candidate reply and the interviewer prompt it answered.
// Prompt is empty for the main question (its text is PendingAnswer.QuestionText).
type AnswerExchange struct {
	Kind   string `json:"kind"`
	Prompt string `json:"prompt,omitempty"`
	Answer string `json:"answer"`
}

// SoftPrompt is the clarify / follow-up / encourage text currently on screen
// for a main question; the next reply to that question answers it.
type SoftPrompt struct {
	QuestionID string `json:"questionId"`
	Kind       string `json:"kind"`
	Prompt     string `json:"prompt"`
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
	OverallScore        float32        `json:"overallScore"`
	PerformanceRating   string         `json:"performanceRating"`
	SummaryText         string         `json:"summaryText"`
	Strengths           []string       `json:"strengths"`
	AreasForImprovement []string       `json:"areasForImprovement"`
	Recommendations     []string       `json:"recommendations"`
	Coverage            []CoverageItem `json:"coverage,omitempty"`
}

// WorkflowStepFailedEvent is published to Kafka when an activity fails after all retries.
type WorkflowStepFailedEvent struct {
	WorkflowID         string `json:"workflowId"`
	SessionID          string `json:"sessionId"`
	Step               string `json:"step"`
	Phase              string `json:"phase"`
	Error              string `json:"error"`
	Timestamp          string `json:"timestamp"`
	CurrentSubPhase    string `json:"currentSubPhase,omitempty"`
	LanguagePreference string `json:"languagePreference,omitempty"`
}
