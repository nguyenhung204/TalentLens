// Package kafka provides a Kafka producer for publishing workflow events.
package kafka

import (
	"context"
	"encoding/json"
	"fmt"
	"log"
	"os"
	"strconv"
	"strings"
	"time"

	"github.com/google/uuid"
	kafkago "github.com/segmentio/kafka-go"

	"github.com/ai-interview/workflow-service/internal/tracing"
	"go.opentelemetry.io/otel/attribute"
	"go.opentelemetry.io/otel/codes"
	"go.opentelemetry.io/otel/trace"
)

const (
	// TopicSessionCompleted is the Kafka topic for session completed events.
	TopicSessionCompleted = "session.completed"

	// TopicWorkflowStepFailed is the Kafka topic for workflow step failed events.
	TopicWorkflowStepFailed = "workflow.step_failed"

	// TopicQuestionGenerated is the Kafka topic for question generated events.
	TopicQuestionGenerated = "workflow.question_generated"

	// TopicEvaluationCompleted is the Kafka topic for evaluation completed events.
	TopicEvaluationCompleted = "workflow.evaluation_completed"

	// TopicAnswerProcessed is the Kafka receipt topic for Temporal turn decisions.
	TopicAnswerProcessed = "workflow.answer_processed"

	// defaultWriteTimeout is the timeout for individual Kafka write operations.
	defaultWriteTimeout = 10 * time.Second

	// defaultMaxRetries is the max number of retries for transient Kafka errors.
	defaultMaxRetries = 3

	// defaultRetryBackoff is the initial backoff duration between retries.
	defaultRetryBackoff = 500 * time.Millisecond

	// defaultBatchTimeout bounds how long a synchronous write waits for more
	// messages to fill a batch. kafka-go defaults to 1s, which made every
	// question/receipt emit on the live turn path block for ~1s.
	defaultBatchTimeout = 5 * time.Millisecond

	// eventSource identifies the originating service in event metadata.
	eventSource = "workflow-service"
)

// DomainEvent is the standard envelope structure for all events published to Kafka.
type DomainEvent struct {
	EventID   string      `json:"event_id"`
	EventType string      `json:"event_type"`
	Timestamp string      `json:"timestamp"`
	Source    string      `json:"source"`
	Payload   interface{} `json:"payload"`
}

// SessionCompletedPayload is the payload for session.completed events.
type SessionCompletedPayload struct {
	SessionID          string      `json:"sessionId"`
	Summary            interface{} `json:"summary"`
	Scores             interface{} `json:"scores"`
	OverallScore       float32     `json:"overall_score,omitempty"`
	DurationSeconds    int         `json:"duration_seconds,omitempty"`
	CurrentSubPhase    string      `json:"currentSubPhase,omitempty"`
	LanguagePreference string      `json:"languagePreference,omitempty"`
}

// WorkflowStepFailedPayload is the payload for workflow.step_failed events.
type WorkflowStepFailedPayload struct {
	WorkflowID         string `json:"workflowId"`
	SessionID          string `json:"sessionId"`
	Step               string `json:"step"`
	Phase              string `json:"phase,omitempty"`
	Error              string `json:"error"`
	CurrentSubPhase    string `json:"currentSubPhase,omitempty"`
	LanguagePreference string `json:"languagePreference,omitempty"`
}

// EvaluationCompletedPayload is the payload for workflow.evaluation_completed events.
type EvaluationCompletedPayload struct {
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

// QuestionGeneratedPayload is the payload for workflow.question_generated events.
type QuestionGeneratedPayload struct {
	SessionID          string `json:"sessionId"`
	UserID             string `json:"userId"`
	QuestionID         string `json:"questionId"`
	TurnID             string `json:"turnId"`
	QuestionText       string `json:"questionText"`
	Topic              string `json:"topic"`
	CurrentSubPhase    string `json:"currentSubPhase,omitempty"`
	LanguagePreference string `json:"languagePreference,omitempty"`
}

// AnswerProcessedPayload confirms how InterviewWorkflow handled one stable submission.
type AnswerProcessedPayload struct {
	SessionID     string `json:"sessionId"`
	UserID        string `json:"userId"`
	SubmissionID  string `json:"submissionId"`
	QuestionID    string `json:"questionId"`
	TurnID        string `json:"turnId"`
	Status        string `json:"status"`
	AppliedAction string `json:"appliedAction,omitempty"`
}

// Producer is a Kafka producer that publishes workflow events with trace context
// propagation and retry logic for transient failures.
type Producer struct {
	writer *kafkago.Writer
}

// ProducerConfig holds configuration for the Kafka producer.
type ProducerConfig struct {
	// Brokers is the list of Kafka broker addresses.
	Brokers []string

	// WriteTimeout is the timeout for individual write operations.
	WriteTimeout time.Duration

	// MaxRetries is the max number of retries for transient errors.
	MaxRetries int

	// RetryBackoff is the initial backoff between retries.
	RetryBackoff time.Duration
}

// DefaultProducerConfig returns a ProducerConfig with defaults from environment variables.
func DefaultProducerConfig() ProducerConfig {
	brokers := os.Getenv("KAFKA_BROKERS")
	if brokers == "" {
		brokers = "kafka-1:9092,kafka-2:9092,kafka-3:9092"
	}

	return ProducerConfig{
		Brokers:      strings.Split(brokers, ","),
		WriteTimeout: defaultWriteTimeout,
		MaxRetries:   defaultMaxRetries,
		RetryBackoff: defaultRetryBackoff,
	}
}

// NewProducer creates a new Kafka producer configured for publishing workflow events.
// The writer uses the topic set per-message (since we publish to multiple topics).
func NewProducer(cfg ProducerConfig) *Producer {
	writer := &kafkago.Writer{
		Addr: kafkago.TCP(cfg.Brokers...),
		// Hash on the message key (sessionId) so every event of one session lands
		// on the same partition and consumers observe it in publish order.
		Balancer:     &kafkago.Hash{},
		BatchTimeout: defaultBatchTimeout,
		WriteTimeout: cfg.WriteTimeout,
		RequiredAcks: kafkago.RequireAll, // Wait for all ISR replicas
		MaxAttempts:  cfg.MaxRetries,
		Async:        false, // Synchronous writes for reliability
	}

	log.Printf("Kafka producer initialized, brokers=%v", cfg.Brokers)
	return &Producer{writer: writer}
}

// Close closes the Kafka writer and flushes any pending messages.
func (p *Producer) Close() error {
	if p.writer != nil {
		return p.writer.Close()
	}
	return nil
}

// PublishSessionCompleted publishes a session.completed event to Kafka with
// the full session summary when a workflow completes successfully.
// Trace context is propagated in Kafka message headers.
func (p *Producer) PublishSessionCompleted(ctx context.Context, sessionID string, summary interface{}, scores interface{}, currentSubPhase string, languagePreference string, durationSeconds int) error {
	ctx, span := tracing.Tracer().Start(ctx, "kafka.publish.session_completed",
		trace.WithSpanKind(trace.SpanKindProducer),
		trace.WithAttributes(
			attribute.String("messaging.system", "kafka"),
			attribute.String("messaging.destination.name", TopicSessionCompleted),
			attribute.String("sessionId", sessionID),
		),
	)
	defer span.End()

	payload := SessionCompletedPayload{
		SessionID:          sessionID,
		Summary:            summary,
		Scores:             scores,
		OverallScore:       overallScoreFromSummary(summary),
		DurationSeconds:    durationSeconds,
		CurrentSubPhase:    currentSubPhase,
		LanguagePreference: languagePreference,
	}

	event := DomainEvent{
		EventID:   deterministicEventID(TopicSessionCompleted, sessionID),
		EventType: TopicSessionCompleted,
		Timestamp: time.Now().UTC().Format(time.RFC3339),
		Source:    eventSource,
		Payload:   payload,
	}

	if err := p.publishEvent(ctx, span, TopicSessionCompleted, sessionID, event); err != nil {
		span.RecordError(err)
		span.SetStatus(codes.Error, "failed to publish session.completed event")
		return fmt.Errorf("publish session.completed: %w", err)
	}

	span.SetStatus(codes.Ok, "")
	log.Printf("[KafkaProducer] Published session.completed event: sessionId=%s, eventId=%s", sessionID, event.EventID)
	return nil
}

// PublishQuestionGenerated publishes a workflow.question_generated event to Kafka
// when a question is successfully generated by the AI Service.
func (p *Producer) PublishQuestionGenerated(ctx context.Context, sessionID, userID, questionID, turnID, questionText, topic string, currentSubPhase string, languagePreference string) error {
	ctx, span := tracing.Tracer().Start(ctx, "kafka.publish.question_generated",
		trace.WithSpanKind(trace.SpanKindProducer),
		trace.WithAttributes(
			attribute.String("messaging.system", "kafka"),
			attribute.String("messaging.destination.name", TopicQuestionGenerated),
			attribute.String("sessionId", sessionID),
			attribute.String("questionId", questionID),
			attribute.String("turnId", turnID),
		),
	)
	defer span.End()

	payload := QuestionGeneratedPayload{
		SessionID:          sessionID,
		UserID:             userID,
		QuestionID:         questionID,
		TurnID:             turnID,
		QuestionText:       questionText,
		Topic:              topic,
		CurrentSubPhase:    currentSubPhase,
		LanguagePreference: languagePreference,
	}

	event := DomainEvent{
		EventID:   deterministicEventID(TopicQuestionGenerated, sessionID, turnID, questionID),
		EventType: TopicQuestionGenerated,
		Timestamp: time.Now().UTC().Format(time.RFC3339),
		Source:    eventSource,
		Payload:   payload,
	}

	if err := p.publishEvent(ctx, span, TopicQuestionGenerated, sessionID, event); err != nil {
		span.RecordError(err)
		span.SetStatus(codes.Error, "failed to publish question_generated event")
		return fmt.Errorf("publish question_generated: %w", err)
	}

	span.SetStatus(codes.Ok, "")
	log.Printf("[KafkaProducer] Published question_generated event: sessionId=%s, questionId=%s, turnId=%s", sessionID, questionID, turnID)
	return nil
}

// PublishAnswerProcessed publishes a durable receipt after Temporal has made
// its deterministic decision for a submit_answer signal.
func (p *Producer) PublishAnswerProcessed(ctx context.Context, payload AnswerProcessedPayload) error {
	ctx, span := tracing.Tracer().Start(ctx, "kafka.publish.answer_processed",
		trace.WithSpanKind(trace.SpanKindProducer),
		trace.WithAttributes(
			attribute.String("messaging.system", "kafka"),
			attribute.String("messaging.destination.name", TopicAnswerProcessed),
			attribute.String("sessionId", payload.SessionID),
			attribute.String("submissionId", payload.SubmissionID),
			attribute.String("turnId", payload.TurnID),
			attribute.String("workflow.receipt_status", payload.Status),
		),
	)
	defer span.End()

	event := DomainEvent{
		EventID: deterministicEventID(TopicAnswerProcessed,
			payload.SessionID, payload.SubmissionID, payload.TurnID, payload.Status),
		EventType: TopicAnswerProcessed,
		Timestamp: time.Now().UTC().Format(time.RFC3339),
		Source:    eventSource,
		Payload:   payload,
	}
	if err := p.publishEvent(ctx, span, TopicAnswerProcessed, payload.SessionID, event); err != nil {
		span.RecordError(err)
		span.SetStatus(codes.Error, "failed to publish answer_processed event")
		return fmt.Errorf("publish answer_processed: %w", err)
	}
	span.SetStatus(codes.Ok, "")
	return nil
}

// PublishEvaluationCompleted publishes a workflow.evaluation_completed event to Kafka
// when an answer has been evaluated by the AI Service, so the API Gateway can push
// real-time evaluation feedback to the client via WebSocket.
func (p *Producer) PublishEvaluationCompleted(ctx context.Context, payload EvaluationCompletedPayload) error {
	ctx, span := tracing.Tracer().Start(ctx, "kafka.publish.evaluation_completed",
		trace.WithSpanKind(trace.SpanKindProducer),
		trace.WithAttributes(
			attribute.String("messaging.system", "kafka"),
			attribute.String("messaging.destination.name", TopicEvaluationCompleted),
			attribute.String("sessionId", payload.SessionID),
			attribute.String("questionId", payload.QuestionID),
		),
	)
	defer span.End()

	event := DomainEvent{
		EventID: deterministicEventID(TopicEvaluationCompleted,
			payload.SessionID, payload.QuestionID, strconv.Itoa(payload.QuestionIndex)),
		EventType: TopicEvaluationCompleted,
		Timestamp: time.Now().UTC().Format(time.RFC3339),
		Source:    eventSource,
		Payload:   payload,
	}

	if err := p.publishEvent(ctx, span, TopicEvaluationCompleted, payload.SessionID, event); err != nil {
		span.RecordError(err)
		span.SetStatus(codes.Error, "failed to publish evaluation_completed event")
		return fmt.Errorf("publish evaluation_completed: %w", err)
	}

	span.SetStatus(codes.Ok, "")
	log.Printf("[KafkaProducer] Published evaluation_completed event: sessionId=%s, questionId=%s, score=%.1f",
		payload.SessionID, payload.QuestionID, payload.Score)
	return nil
}

// PublishWorkflowStepFailed publishes a workflow.step_failed event
// an activity exceeds all retry attempts.
// Trace context is propagated in Kafka message headers.
func (p *Producer) PublishWorkflowStepFailed(ctx context.Context, workflowID string, sessionID string, step string, phase string, errMsg string, currentSubPhase string, languagePreference string) error {
	ctx, span := tracing.Tracer().Start(ctx, "kafka.publish.workflow_step_failed",
		trace.WithSpanKind(trace.SpanKindProducer),
		trace.WithAttributes(
			attribute.String("messaging.system", "kafka"),
			attribute.String("messaging.destination.name", TopicWorkflowStepFailed),
			attribute.String("workflow.id", workflowID),
			attribute.String("session.id", sessionID),
			attribute.String("workflow.step", step),
		),
	)
	defer span.End()

	payload := WorkflowStepFailedPayload{
		WorkflowID:         workflowID,
		SessionID:          sessionID,
		Step:               step,
		Phase:              phase,
		Error:              errMsg,
		CurrentSubPhase:    currentSubPhase,
		LanguagePreference: languagePreference,
	}

	// Prefer sessionId as the Kafka key so consumers can partition/dedupe by session.
	key := sessionID
	if key == "" {
		key = workflowID
	}

	event := DomainEvent{
		EventID:   uuid.New().String(),
		EventType: TopicWorkflowStepFailed,
		Timestamp: time.Now().UTC().Format(time.RFC3339),
		Source:    eventSource,
		Payload:   payload,
	}

	if err := p.publishEvent(ctx, span, TopicWorkflowStepFailed, key, event); err != nil {
		span.RecordError(err)
		span.SetStatus(codes.Error, "failed to publish workflow.step_failed event")
		return fmt.Errorf("publish workflow.step_failed: %w", err)
	}

	span.SetStatus(codes.Ok, "")
	log.Printf("[KafkaProducer] Published workflow.step_failed event: workflowId=%s, sessionId=%s, step=%s, eventId=%s", workflowID, sessionID, step, event.EventID)
	return nil
}

// publishEvent handles the actual serialization and publishing of an event to Kafka
// with trace context injection into message headers and retry logic.
func (p *Producer) publishEvent(ctx context.Context, span trace.Span, topic string, key string, event DomainEvent) error {
	value, err := json.Marshal(event)
	if err != nil {
		return fmt.Errorf("marshal event: %w", err)
	}

	// Inject trace context into Kafka message headers
	headers := tracing.InjectTraceContextToKafkaHeaders(ctx, nil)

	// Add event metadata headers
	headers = append(headers,
		kafkago.Header{Key: "event_id", Value: []byte(event.EventID)},
		kafkago.Header{Key: "event_type", Value: []byte(event.EventType)},
		kafkago.Header{Key: "source", Value: []byte(event.Source)},
	)

	msg := kafkago.Message{
		Topic:   topic,
		Key:     []byte(key),
		Value:   value,
		Headers: headers,
	}

	span.SetAttributes(
		attribute.String("messaging.event_id", event.EventID),
		attribute.Int("messaging.message.body_size", len(value)),
	)

	// The kafka-go Writer already has MaxAttempts configured for retries.
	// We use a context with timeout as an additional safety net.
	writeCtx, cancel := context.WithTimeout(ctx, defaultWriteTimeout)
	defer cancel()

	if err := p.writer.WriteMessages(writeCtx, msg); err != nil {
		return fmt.Errorf("write message to topic %s: %w", topic, err)
	}

	return nil
}

// eventIDNamespace scopes deterministic workflow event IDs (UUIDv5).
var eventIDNamespace = uuid.NewSHA1(uuid.NameSpaceURL, []byte("urn:ai-interview:workflow-service:event"))

// deterministicEventID derives a stable EventID from the identity of one
// logical event. Temporal retries an emit activity on timeout even when the
// first write reached Kafka, so a per-attempt uuid.New() would hand consumers
// two different IDs for one fact; a stable ID lets them dedupe on event_id.
// Parts are length-prefixed so ("a:b","c") and ("a","b:c") cannot collide.
func deterministicEventID(eventType string, parts ...string) string {
	var b strings.Builder
	b.WriteString(eventType)
	for _, part := range parts {
		b.WriteString("|")
		b.WriteString(strconv.Itoa(len(part)))
		b.WriteString(":")
		b.WriteString(part)
	}
	return uuid.NewSHA1(eventIDNamespace, []byte(b.String())).String()
}

func overallScoreFromSummary(summary interface{}) float32 {
	if summary == nil {
		return 0
	}
	b, err := json.Marshal(summary)
	if err != nil {
		return 0
	}
	var m map[string]interface{}
	if err := json.Unmarshal(b, &m); err != nil {
		return 0
	}
	if v, ok := m["overallScore"].(float64); ok {
		return float32(v)
	}
	if v, ok := m["overall_score"].(float64); ok {
		return float32(v)
	}
	return 0
}
