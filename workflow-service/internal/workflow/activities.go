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

	// EmitWorkflowStepFailedActivityName is the activity that publishes a workflow_step_failed event to Kafka.
	EmitWorkflowStepFailedActivityName = "EmitWorkflowStepFailed"

	// EmitSessionCompletedActivityName is the activity that publishes a session.completed event to Kafka.
	EmitSessionCompletedActivityName = "EmitSessionCompleted"

	// EmitQuestionGeneratedActivityName is the activity that publishes a workflow.question_generated event to Kafka.
	EmitQuestionGeneratedActivityName = "EmitQuestionGenerated"

	// EmitEvaluationCompletedActivityName is the activity that publishes a workflow.evaluation_completed event to Kafka.
	EmitEvaluationCompletedActivityName = "EmitEvaluationCompleted"

	// ScheduleReminderActivityName is the activity that schedules interview reminders.
	ScheduleReminderActivityName = "ScheduleReminder"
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
}

// EvaluateAnswerInput is the input for the EvaluateAnswer activity.
type EvaluateAnswerInput struct {
	SessionID          string `json:"sessionId"`
	QuestionID         string `json:"questionId"`
	QuestionText       string `json:"questionText"`
	AnswerText         string `json:"answerText"`
	JDID               string `json:"jdId"`
	LanguagePreference string `json:"languagePreference"` // "en" or "vi"
}

// GenerateSessionSummaryInput is the input for the GenerateSessionSummary activity.
type GenerateSessionSummaryInput struct {
	SessionID          string             `json:"sessionId"`
	Evaluations        []EvaluationRecord `json:"evaluations"`
	Questions          []QuestionRecord   `json:"questions"`
	LanguagePreference string             `json:"languagePreference"` // "en" or "vi"
}

// EmitSessionCompletedInput is the input for the EmitSessionCompleted activity.
type EmitSessionCompletedInput struct {
	SessionID          string          `json:"sessionId"`
	Summary            *SessionSummary `json:"summary"`
	Scores             []ScoreEntry    `json:"scores"`
	CurrentSubPhase    string          `json:"currentSubPhase,omitempty"`    // Phase at completion: "cv_discovery", "warm_up", "structured"
	LanguagePreference string          `json:"languagePreference,omitempty"` // "en" or "vi"
}

// ScoreEntry represents an individual question score in the session completion event.
type ScoreEntry struct {
	QuestionID string  `json:"questionId"`
	Score      float32 `json:"score"`
}

// EmitEvaluationCompletedInput is the input for the EmitEvaluationCompleted activity.
type EmitEvaluationCompletedInput struct {
	SessionID              string   `json:"sessionId"`
	QuestionID             string   `json:"questionId"`
	QuestionIndex          int      `json:"questionIndex"`
	Score                  float32  `json:"score"`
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
