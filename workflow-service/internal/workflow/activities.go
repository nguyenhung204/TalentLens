package workflow

// Activity names used by the InterviewWorkflow.
// These are string constants referencing activity functions that are
// implemented in InterviewActivities and registered with Temporal.
const (
	// GenerateQuestionActivityName is the activity that calls AI Service to generate a question.
	GenerateQuestionActivityName = "GenerateQuestion"

	// EvaluateAnswerActivityName is the activity that calls AI Service to evaluate an answer.
	EvaluateAnswerActivityName = "EvaluateAnswer"

	// GenerateSessionSummaryActivityName is the activity that calls AI Service to generate a session summary.
	GenerateSessionSummaryActivityName = "GenerateSessionSummary"

	// CheckOfflineReadyActivityName reports whether offline STT write-back finished for session QA.
	CheckOfflineReadyActivityName = "CheckOfflineReady"

	// SyncPendingAnswersActivityName refreshes pending answer text from interview_qa (offline write-back).
	SyncPendingAnswersActivityName = "SyncPendingAnswers"

	// EmitWorkflowStepFailedActivityName is the activity that publishes a workflow_step_failed event to Kafka.
	EmitWorkflowStepFailedActivityName = "EmitWorkflowStepFailed"

	// EmitSessionCompletedActivityName is the activity that publishes a session.completed event to Kafka.
	EmitSessionCompletedActivityName = "EmitSessionCompleted"

	// EmitQuestionGeneratedActivityName is the activity that publishes a workflow.question_generated event to Kafka.
	EmitQuestionGeneratedActivityName = "EmitQuestionGenerated"

	// EmitEvaluationCompletedActivityName is the activity that publishes a workflow.evaluation_completed event to Kafka.
	EmitEvaluationCompletedActivityName = "EmitEvaluationCompleted"

	// EmitAnswerProcessedActivityName publishes the final Temporal decision for
	// one stable submission ID so Gateway can close its durable relay record.
	EmitAnswerProcessedActivityName = "EmitAnswerProcessed"

	// ScheduleReminderActivityName is the activity that schedules interview reminders.
	ScheduleReminderActivityName = "ScheduleReminder"

	// RouteNextTurnActivityName is the pure I/O activity that asks the AI service
	// how to continue the live interview (encourage | clarify | next).
	RouteNextTurnActivityName = "RouteNextTurn"

	// AppendCrossAnswerActivityName appends overlap excerpts onto a prior interview_qa row.
	AppendCrossAnswerActivityName = "AppendCrossAnswer"

	// EvaluateSessionActivityName is the holistic Evidence Hunter pass.
	EvaluateSessionActivityName = "EvaluateSession"
)

// GenerateQuestionInput is the input for the GenerateQuestion activity.
type GenerateQuestionInput struct {
	SessionID           string              `json:"sessionId"`
	JDID                string              `json:"jdId"`
	CVID                string              `json:"cvId"`
	QuestionIndex       int                 `json:"questionIndex"`
	LanguagePreference  string              `json:"languagePreference"`            // "en" or "vi"
	InterviewPhase      string              `json:"interviewPhase"`                // "cv_discovery", "warm_up", "structured"
	ConversationHistory []ConversationEntry `json:"conversationHistory,omitempty"` // Previous conversation turns
	HasCV               bool                `json:"hasCv"`
	IsGreeting          bool                `json:"isGreeting,omitempty"` // When true, generate greeting turn (not a technical question)
	// Hydrated context (loaded from Postgres by activity — never pass IDs as text)
	JobDescriptionText string   `json:"jobDescriptionText,omitempty"`
	Competencies       []string `json:"competencies,omitempty"`
	CvDataJSON         string   `json:"cvDataJson,omitempty"`
	ExpectedAnswer     string   `json:"expectedAnswer,omitempty"`
	QuestionTextPreset string   `json:"questionTextPreset,omitempty"` // HR bank question — skip LLM generate
}

// RouteNextTurnInput is the input for the RouteNextTurn activity (pure I/O).
// Counters are read-only hints; the workflow owns caps and mutation.
type RouteNextTurnInput struct {
	SessionID             string              `json:"sessionId"`
	LanguagePreference    string              `json:"languagePreference"`
	CurrentQuestionText   string              `json:"currentQuestionText"`
	AnswerText            string              `json:"answerText"`
	ConversationalContext string              `json:"conversationalContext,omitempty"`
	ContextSource         string              `json:"contextSource,omitempty"`
	ContextConfidence     float32             `json:"contextConfidence,omitempty"`
	ConversationHistory   []ConversationEntry `json:"conversationHistory,omitempty"`
	JobDescriptionText    string              `json:"jobDescriptionText,omitempty"`
	CvSummary             string              `json:"cvSummary,omitempty"`
	EncourageCount        int                 `json:"encourageCount"`
	ClarifyCount          int                 `json:"clarifyCount"`
	ConsecutiveRedirects  int                 `json:"consecutiveRedirects"`
	JDID                  string              `json:"jdId,omitempty"`
	CVID                  string              `json:"cvId,omitempty"`
	ExpectedConcepts      []string            `json:"expectedConcepts,omitempty"`
	PreviousTopics        []PreviousTopic     `json:"previousTopics,omitempty"`
	FollowUpDepth         int                 `json:"followUpDepth,omitempty"`
	MaxFollowUpDepth      int                 `json:"maxFollowUpDepth,omitempty"`
	ExploredTopics        []string            `json:"exploredTopics,omitempty"`
	ConceptsCovered       []string            `json:"conceptsCovered,omitempty"`
	PendingConfirmTopic   string              `json:"pendingConfirmTopic,omitempty"`
}

// RouteNextTurnResult is the validated action returned by RouteNextTurn.
type RouteNextTurnResult struct {
	Action               string         `json:"action"` // encourage | clarify | redirect | wait | confirm | follow_up | next
	SpokenText           string         `json:"spokenText"`
	Reason               string         `json:"reason,omitempty"`
	OverlapHits          []OverlapHit   `json:"overlapHits,omitempty"`
	FollowUp             TopicCandidate `json:"followUp,omitempty"`
	ConceptsCoveredDelta []string       `json:"conceptsCoveredDelta,omitempty"`
	Relevance            float32        `json:"relevance,omitempty"`
	MissingConcepts      []string       `json:"missingConcepts,omitempty"`
}

// AppendCrossAnswerInput writes an overlap excerpt onto a prior question row.
type AppendCrossAnswerInput struct {
	SessionID     string `json:"sessionId"`
	QuestionIndex int    `json:"questionIndex"`
	Excerpt       string `json:"excerpt"`
}

// EvaluateSessionInput is the holistic post-interview evaluation payload.
type EvaluateSessionInput struct {
	SessionID          string                  `json:"sessionId"`
	JDID               string                  `json:"jdId"`
	LanguagePreference string                  `json:"languagePreference"`
	Turns              []SessionEvaluationTurn `json:"turns"`
}

// SessionEvaluationTurn is one Q/A + rubric for EvaluateSession.
type SessionEvaluationTurn struct {
	QuestionIndex    int      `json:"questionIndex"`
	QuestionID       string   `json:"questionId"`
	QuestionText     string   `json:"questionText"`
	AnswerText       string   `json:"answerText"`
	ExpectedConcepts []string `json:"expectedConcepts,omitempty"`
	ExpectedAnswer   string   `json:"expectedAnswer,omitempty"`
	// Exchanges keeps conversation order inside the question (main answer,
	// then each soft-turn prompt with its reply) for the evaluator.
	Exchanges []AnswerExchange `json:"exchanges,omitempty"`
}

// CoverageItem is one global-rubric cell for the HR matrix.
type CoverageItem struct {
	Concept               string `json:"concept"`
	Status                string `json:"status"` // covered | vague | missing
	Quote                 string `json:"quote,omitempty"`
	SourceQuestionIndex   int    `json:"source_question_index"`
	AssignedQuestionIndex int    `json:"assigned_question_index"`
	StartMs               int64  `json:"start_ms,omitempty"`
	EndMs                 int64  `json:"end_ms,omitempty"`
}

// SessionEvaluationResult is the Evidence Hunter output.
type SessionEvaluationResult struct {
	OverallScore        float32            `json:"overallScore"`
	PerformanceRating   string             `json:"performanceRating"`
	SummaryText         string             `json:"summaryText"`
	Strengths           []string           `json:"strengths"`
	AreasForImprovement []string           `json:"areasForImprovement"`
	Recommendations     []string           `json:"recommendations"`
	Coverage            []CoverageItem     `json:"coverage,omitempty"`
	PerQuestion         []EvaluationRecord `json:"perQuestion,omitempty"`
}

// EvaluateAnswerInput is the input for the EvaluateAnswer activity.
type EvaluateAnswerInput struct {
	SessionID          string   `json:"sessionId"`
	QuestionID         string   `json:"questionId"`
	QuestionText       string   `json:"questionText"`
	AnswerText         string   `json:"answerText"`
	JDID               string   `json:"jdId"`
	LanguagePreference string   `json:"languagePreference"` // "en" or "vi"
	JobDescriptionText string   `json:"jobDescriptionText,omitempty"`
	Competencies       []string `json:"competencies,omitempty"`
	// Campaign/invite expected answer (org override). When empty, EvaluateAnswer
	// hydrates it from invite questions_snapshot / campaign_questions.
	ExpectedAnswer string `json:"expectedAnswer,omitempty"`
	// Workflow question index (0 = greeting). Used to resolve the correct
	// campaign/invite rubric via PrescribedBankIndex.
	QuestionIndex int `json:"questionIndex,omitempty"`
}

// GenerateSessionSummaryInput is the input for the GenerateSessionSummary activity.
type GenerateSessionSummaryInput struct {
	SessionID          string             `json:"sessionId"`
	Evaluations        []EvaluationRecord `json:"evaluations"`
	Questions          []QuestionRecord   `json:"questions"`
	LanguagePreference string             `json:"languagePreference"` // "en" or "vi"
}

// CheckOfflineReadyInput is the input for CheckOfflineReady.
type CheckOfflineReadyInput struct {
	SessionID string `json:"sessionId"`
}

// OfflineReadyStatus reports whether offline STT and rich media are ready.
type OfflineReadyStatus struct {
	Ready          bool `json:"ready"`
	WithAudio      int  `json:"withAudio"`
	Decided        int  `json:"decided"`
	RichMediaReady bool `json:"richMediaReady"`
}

// SyncPendingAnswersInput refreshes pending answer text from Postgres.
type SyncPendingAnswersInput struct {
	SessionID string          `json:"sessionId"`
	Pending   []PendingAnswer `json:"pending"`
}

// EmitSessionCompletedInput is the input for the EmitSessionCompleted activity.
type EmitSessionCompletedInput struct {
	SessionID          string          `json:"sessionId"`
	Summary            *SessionSummary `json:"summary"`
	Scores             []ScoreEntry    `json:"scores"`
	CurrentSubPhase    string          `json:"currentSubPhase,omitempty"`    // Phase at completion: "cv_discovery", "warm_up", "structured"
	LanguagePreference string          `json:"languagePreference,omitempty"` // "en" or "vi"
	DurationSeconds    int             `json:"durationSeconds,omitempty"`    // Session start to completion, from workflow time
}

// ScoreEntry represents an individual question score in the session completion event.
type ScoreEntry struct {
	QuestionID       string                 `json:"questionId"`
	QuestionIndex    int                    `json:"question_index"`
	QuestionText     string                 `json:"question_text"`
	AnswerText       string                 `json:"answer_text"`
	Score            float32                `json:"score"`
	Feedback         map[string]interface{} `json:"feedback,omitempty"`
	ExpectedConcepts []string               `json:"expected_concepts,omitempty"`
}

// EmitEvaluationCompletedInput is the input for the EmitEvaluationCompleted activity.
type EmitEvaluationCompletedInput struct {
	SessionID              string   `json:"sessionId"`
	UserID                 string   `json:"userId,omitempty"`
	QuestionID             string   `json:"questionId"`
	QuestionIndex          int      `json:"questionIndex"`
	Score                  float32  `json:"score"`
	Feedback               string   `json:"feedback,omitempty"`
	Strengths              []string `json:"strengths"`
	Weaknesses             []string `json:"weaknesses"`
	ImprovementSuggestions []string `json:"improvementSuggestions"`
	FollowUpSuggestion     string   `json:"followUpSuggestion,omitempty"`
	LanguagePreference     string   `json:"languagePreference,omitempty"`
}

// ScheduleReminderInput is the input for the ScheduleReminder activity.
type ScheduleReminderInput struct {
	SessionID    string `json:"sessionId"`
	UserID       string `json:"userId"`
	ReminderType string `json:"reminderType"` // "session_start", "session_timeout_warning"
	ScheduledAt  string `json:"scheduledAt"`
}
