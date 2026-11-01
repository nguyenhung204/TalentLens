package workflow

import (
	"context"
	"fmt"
	"log"

	"github.com/ai-interview/workflow-service/internal/kafka"
	"github.com/ai-interview/workflow-service/internal/tracing"
	"go.opentelemetry.io/otel/attribute"
	"go.opentelemetry.io/otel/codes"
)

// EmitQuestionGeneratedInput is the input for the EmitQuestionGenerated activity.
type EmitQuestionGeneratedInput struct {
	SessionID          string `json:"sessionId"`
	UserID             string `json:"userId"`
	QuestionID         string `json:"questionId"`
	TurnID             string `json:"turnId"`
	QuestionText       string `json:"questionText"`
	Topic              string `json:"topic"`
	CurrentSubPhase    string `json:"currentSubPhase,omitempty"`    // "cv_discovery", "warm_up", "structured"
	LanguagePreference string `json:"languagePreference,omitempty"` // "en" or "vi"
}

// EmitAnswerProcessedInput is the durable receipt of one submit_answer signal.
type EmitAnswerProcessedInput struct {
	SessionID     string `json:"sessionId"`
	UserID        string `json:"userId"`
	SubmissionID  string `json:"submissionId"`
	QuestionID    string `json:"questionId"`
	TurnID        string `json:"turnId"`
	Status        string `json:"status"`
	AppliedAction string `json:"appliedAction,omitempty"`
}

// EmitAnswerProcessed publishes a workflow.answer_processed receipt. Temporal
// retries this activity, so Gateway can safely wait before closing its relay row.
func (a *InterviewActivities) EmitAnswerProcessed(ctx context.Context, input EmitAnswerProcessedInput) error {
	if input.SubmissionID == "" {
		return nil // rolling-deployment compatibility: legacy clients have no key
	}
	if a.kafkaProducer == nil {
		return fmt.Errorf("Kafka producer is not configured")
	}
	if err := a.kafkaProducer.PublishAnswerProcessed(ctx, kafka.AnswerProcessedPayload{
		SessionID:     input.SessionID,
		UserID:        input.UserID,
		SubmissionID:  input.SubmissionID,
		QuestionID:    input.QuestionID,
		TurnID:        input.TurnID,
		Status:        input.Status,
		AppliedAction: input.AppliedAction,
	}); err != nil {
		return fmt.Errorf("emit answer_processed: %w", err)
	}
	return nil
}

// EmitQuestionGenerated is a Temporal activity that publishes a workflow.question_generated
// event to Kafka when a question is successfully generated.
func (a *InterviewActivities) EmitQuestionGenerated(ctx context.Context, input EmitQuestionGeneratedInput) error {
	ctx, span := tracing.StartActivitySpan(ctx, "workflow.activity.emit_question_generated", input.SessionID,
		attribute.String("questionId", input.QuestionID),
	)
	defer span.End()

	if a.kafkaProducer == nil {
		err := fmt.Errorf("Kafka producer is not configured")
		log.Printf("[EmitQuestionGenerated] %v: sessionId=%s", err, input.SessionID)
		span.RecordError(err)
		span.SetStatus(codes.Error, err.Error())
		return err
	}

	if err := a.kafkaProducer.PublishQuestionGenerated(ctx, input.SessionID, input.UserID, input.QuestionID, input.TurnID, input.QuestionText, input.Topic, input.CurrentSubPhase, input.LanguagePreference); err != nil {
		span.RecordError(err)
		span.SetStatus(codes.Error, "failed to publish question_generated event")
		return fmt.Errorf("emit question_generated: %w", err)
	}

	span.SetStatus(codes.Ok, "")
	return nil
}

// EmitEvaluationCompleted is a Temporal activity that publishes a workflow.evaluation_completed
// event to Kafka so the API Gateway can push real-time evaluation feedback to the client via WebSocket.
func (a *InterviewActivities) EmitEvaluationCompleted(ctx context.Context, input EmitEvaluationCompletedInput) error {
	ctx, span := tracing.StartActivitySpan(ctx, "workflow.activity.emit_evaluation_completed", input.SessionID,
		attribute.String("questionId", input.QuestionID),
	)
	defer span.End()

	if a.kafkaProducer == nil {
		log.Printf("[EmitEvaluationCompleted] No Kafka producer configured, skipping: sessionId=%s", input.SessionID)
		span.SetStatus(codes.Ok, "no producer configured")
		return nil
	}

	if err := a.kafkaProducer.PublishEvaluationCompleted(ctx, kafka.EvaluationCompletedPayload{
		SessionID:              input.SessionID,
		UserID:                 input.UserID,
		QuestionID:             input.QuestionID,
		QuestionIndex:          input.QuestionIndex,
		Score:                  input.Score,
		Feedback:               input.Feedback,
		Strengths:              input.Strengths,
		Weaknesses:             input.Weaknesses,
		ImprovementSuggestions: input.ImprovementSuggestions,
		FollowUpSuggestion:     input.FollowUpSuggestion,
		LanguagePreference:     input.LanguagePreference,
	}); err != nil {
		span.RecordError(err)
		span.SetStatus(codes.Error, "failed to publish evaluation_completed event")
		return fmt.Errorf("emit evaluation_completed: %w", err)
	}

	span.SetStatus(codes.Ok, "")
	return nil
}

// EmitWorkflowStepFailed is a Temporal activity that publishes a workflow_step_failed
// event to Kafka. This is called when an activity fails after all retries.
// It uses the Kafka producer with trace context propagation.
func (a *InterviewActivities) EmitWorkflowStepFailed(ctx context.Context, event WorkflowStepFailedEvent) error {
	ctx, span := tracing.StartActivitySpan(ctx, "workflow.activity.emit_step_failed", event.SessionID,
		attribute.String("event.step", event.Step),
		attribute.String("event.phase", event.Phase),
	)
	defer span.End()

	if a.kafkaProducer == nil {
		log.Printf("[EmitWorkflowStepFailed] No Kafka producer configured, skipping: workflowId=%s, step=%s",
			event.WorkflowID, event.Step)
		span.SetStatus(codes.Ok, "no producer configured")
		return nil
	}

	if err := a.kafkaProducer.PublishWorkflowStepFailed(ctx, event.WorkflowID, event.SessionID, event.Step, event.Phase, event.Error, event.CurrentSubPhase, event.LanguagePreference); err != nil {
		span.RecordError(err)
		span.SetStatus(codes.Error, "failed to publish workflow_step_failed event")
		return fmt.Errorf("emit workflow_step_failed: %w", err)
	}

	span.SetStatus(codes.Ok, "")
	return nil
}

// EmitSessionCompleted is a Temporal activity that publishes a session.completed
// event to Kafka with the full session summary when a workflow completes successfully.
// It uses the Kafka producer with trace context propagation.
func (a *InterviewActivities) EmitSessionCompleted(ctx context.Context, input EmitSessionCompletedInput) error {
	ctx, span := tracing.StartActivitySpan(ctx, "workflow.activity.emit_session_completed", input.SessionID)
	defer span.End()

	if a.kafkaProducer == nil {
		log.Printf("[EmitSessionCompleted] No Kafka producer configured, skipping: sessionId=%s", input.SessionID)
		span.SetStatus(codes.Ok, "no producer configured")
		return nil
	}

	// Build scores for gateway persistence (question + answer + feedback).
	scores := make([]map[string]interface{}, 0, len(input.Scores))
	for _, s := range input.Scores {
		entry := map[string]interface{}{
			"questionId":     s.QuestionID,
			"question_index": s.QuestionIndex,
			"question_text":  s.QuestionText,
			"answer_text":    s.AnswerText,
			"score":          s.Score,
		}
		if s.Feedback != nil {
			entry["feedback"] = s.Feedback
		}
		if len(s.ExpectedConcepts) > 0 {
			entry["expected_concepts"] = s.ExpectedConcepts
		}
		scores = append(scores, entry)
	}

	if err := a.kafkaProducer.PublishSessionCompleted(ctx, input.SessionID, input.Summary, scores, input.CurrentSubPhase, input.LanguagePreference, input.DurationSeconds); err != nil {
		span.RecordError(err)
		span.SetStatus(codes.Error, "failed to publish session.completed event")
		return fmt.Errorf("emit session.completed: %w", err)
	}

	span.SetStatus(codes.Ok, "")
	return nil
}
