package workflow

import (
	"context"
	"encoding/json"
	"fmt"
	"log"
	"math"
	"os"
	"strconv"
	"time"

	pb "github.com/ai-interview/generated"
	"github.com/ai-interview/workflow-service/internal/kafka"
	"github.com/ai-interview/workflow-service/internal/tracing"
	"go.opentelemetry.io/otel/attribute"
	"go.opentelemetry.io/otel/codes"
	"go.opentelemetry.io/otel/trace"
	"google.golang.org/grpc"
	"google.golang.org/grpc/metadata"
)

const (
	// defaultAIServiceURL is the default address for the AI Service gRPC endpoint.
	defaultAIServiceURL = "ai-service:50051"

	// grpcDeadline is the per-call deadline for gRPC calls to the AI Service.
	grpcDeadline = 30 * time.Second

	// maxRetryAttempts is the maximum number of retry attempts for transient gRPC errors.
	maxRetryAttempts = 3

	// initialRetryInterval is the base interval for exponential backoff.
	initialRetryInterval = 1 * time.Second

	// backoffCoefficient is the multiplier for exponential backoff.
	backoffCoefficient = 2.0
)

// InterviewActivities holds the dependencies for Temporal activity implementations
// that call the AI Service via gRPC for question generation, answer evaluation,
// and session summary generation. It also publishes workflow events to Kafka.
type InterviewActivities struct {
	aiClient      pb.AIServiceClient
	conn          *grpc.ClientConn
	kafkaProducer *kafka.Producer
}

// NewInterviewActivities creates InterviewActivities with a traced gRPC connection
// to the AI Service and a Kafka producer for publishing workflow events.
// The connection uses OpenTelemetry instrumentation for automatic
// trace context propagation via the tracing package.
func NewInterviewActivities() (*InterviewActivities, error) {
	aiServiceURL := os.Getenv("AI_SERVICE_URL")
	if aiServiceURL == "" {
		aiServiceURL = defaultAIServiceURL
	}

	conn, err := tracing.NewTracedGRPCConnection(aiServiceURL)
	if err != nil {
		return nil, fmt.Errorf("failed to create gRPC connection to AI Service at %s: %w", aiServiceURL, err)
	}

	client := pb.NewAIServiceClient(conn)

	// Initialize Kafka producer for workflow event publishing
	kafkaCfg := kafka.DefaultProducerConfig()
	producer := kafka.NewProducer(kafkaCfg)

	return &InterviewActivities{
		aiClient:      client,
		conn:          conn,
		kafkaProducer: producer,
	}, nil
}

// NewInterviewActivitiesWithClient creates InterviewActivities with a provided
// AIServiceClient and optional Kafka producer. Useful for testing with mock clients.
func NewInterviewActivitiesWithClient(client pb.AIServiceClient, producer *kafka.Producer) *InterviewActivities {
	return &InterviewActivities{
		aiClient:      client,
		kafkaProducer: producer,
	}
}

// Close closes the underlying gRPC connection and Kafka producer.
func (a *InterviewActivities) Close() error {
	var errs []error
	if a.conn != nil {
		if err := a.conn.Close(); err != nil {
			errs = append(errs, err)
		}
	}
	if a.kafkaProducer != nil {
		if err := a.kafkaProducer.Close(); err != nil {
			errs = append(errs, err)
		}
	}
	if len(errs) > 0 {
		return fmt.Errorf("close errors: %v", errs)
	}
	return nil
}

// GenerateQuestion is a Temporal activity that calls the AI Service via gRPC to
// generate a contextually relevant interview question. It implements gRPC retry
// logic with exponential backoff (up to 3 attempts) and enforces a 30-second
// gRPC deadline per attempt. Creates an OpenTelemetry child span for tracing.
// Attaches bilingual metadata (language_preference, interview_phase, has_cv,
// conversation_history) as gRPC headers for the AI Service to extract.
func (a *InterviewActivities) GenerateQuestion(ctx context.Context, input GenerateQuestionInput) (*QuestionRecord, error) {
	ctx, span := tracing.StartQuestionGenerationSpan(ctx, input.SessionID, input.QuestionIndex)
	defer span.End()

	span.SetAttributes(
		attribute.String("activity.jd_id", input.JDID),
		attribute.String("activity.cv_id", input.CVID),
		attribute.String("activity.language_preference", input.LanguagePreference),
		attribute.String("activity.interview_phase", input.InterviewPhase),
		attribute.Bool("activity.has_cv", input.HasCV),
	)

	req := &pb.QuestionRequest{
		SessionId:     input.SessionID,
		QuestionIndex: int32(input.QuestionIndex),
		// Note: JDID and CVID are passed as context; the AI Service resolves
		// full JD text and CV data from its own read model or cache.
		JobDescriptionText: input.JDID,
		Competencies:       nil, // Will be populated by AI Service based on JDID
		CvData:             nil, // Will be populated by AI Service based on CVID
	}

	// Attach bilingual interview flow metadata to gRPC context
	md := buildBilingualMetadata(input.LanguagePreference, input.InterviewPhase, input.HasCV, input.ConversationHistory)

	resp, err := retryGRPCCall(ctx, span, "GenerateQuestion", func(callCtx context.Context) (*pb.QuestionResponse, error) {
		callCtx = metadata.NewOutgoingContext(callCtx, md)
		return a.aiClient.GenerateQuestion(callCtx, req)
	})
	if err != nil {
		span.RecordError(err)
		span.SetStatus(codes.Error, "GenerateQuestion failed after retries")
		return nil, fmt.Errorf("GenerateQuestion failed: %w", err)
	}

	span.SetAttributes(
		attribute.String("question.generated_id", resp.GetQuestionId()),
		attribute.String("question.topic", resp.GetTopic()),
	)
	span.SetStatus(codes.Ok, "")

	return &QuestionRecord{
		QuestionID:      resp.GetQuestionId(),
		QuestionText:    resp.GetQuestionText(),
		Topic:           resp.GetTopic(),
		DifficultyLevel: resp.GetDifficultyLevel(),
	}, nil
}

// EvaluateAnswer is a Temporal activity that calls the AI Service via gRPC to
// evaluate a candidate's answer and return structured feedback. It implements
// gRPC retry logic with exponential backoff (up to 3 attempts) and enforces a
// 30-second gRPC deadline per attempt. Creates an OpenTelemetry child span for tracing.
// Attaches language_preference as gRPC metadata for the AI Service.
func (a *InterviewActivities) EvaluateAnswer(ctx context.Context, input EvaluateAnswerInput) (*EvaluationRecord, error) {
	ctx, span := tracing.StartEvaluationSpan(ctx, input.SessionID, 0)
	defer span.End()

	span.SetAttributes(
		attribute.String("evaluation.question_id", input.QuestionID),
		attribute.String("activity.jd_id", input.JDID),
		attribute.String("activity.language_preference", input.LanguagePreference),
	)

	req := &pb.EvaluationRequest{
		QuestionId:         input.QuestionID,
		SessionId:          input.SessionID,
		QuestionText:       input.QuestionText,
		AnswerText:         input.AnswerText,
		JobDescriptionText: input.JDID,
		Competencies:       nil, // Will be populated by AI Service based on JD context
	}

	// Attach language preference metadata to gRPC context
	md := buildBilingualMetadata(input.LanguagePreference, "", false, nil)

	resp, err := retryGRPCCall(ctx, span, "EvaluateAnswer", func(callCtx context.Context) (*pb.EvaluationResponse, error) {
		callCtx = metadata.NewOutgoingContext(callCtx, md)
		return a.aiClient.EvaluateAnswer(callCtx, req)
	})
	if err != nil {
		span.RecordError(err)
		span.SetStatus(codes.Error, "EvaluateAnswer failed after retries")
		return nil, fmt.Errorf("EvaluateAnswer failed: %w", err)
	}

	span.SetAttributes(
		attribute.Float64("evaluation.score", float64(resp.GetScore())),
	)
	span.SetStatus(codes.Ok, "")

	return &EvaluationRecord{
		QuestionID:             input.QuestionID,
		AnswerText:             input.AnswerText,
		Score:                  resp.GetScore(),
		Strengths:              resp.GetStrengths(),
		Weaknesses:             resp.GetWeaknesses(),
		ImprovementSuggestions: resp.GetImprovementSuggestions(),
		FollowUpSuggestion:     resp.GetFollowUpSuggestion(),
	}, nil
}

// GenerateSessionSummary is a Temporal activity that calls the AI Service via gRPC
// to generate a comprehensive session summary with overall performance rating. It
// implements gRPC retry logic with exponential backoff (up to 3 attempts) and enforces
// a 30-second gRPC deadline per attempt. Creates an OpenTelemetry child span for tracing.
// Attaches language_preference as gRPC metadata for the AI Service.
func (a *InterviewActivities) GenerateSessionSummary(ctx context.Context, input GenerateSessionSummaryInput) (*SessionSummary, error) {
	ctx, span := tracing.StartSummarySpan(ctx, input.SessionID)
	defer span.End()

	span.SetAttributes(
		attribute.Int("summary.qa_count", len(input.Evaluations)),
		attribute.Int("summary.questions_count", len(input.Questions)),
		attribute.String("activity.language_preference", input.LanguagePreference),
	)

	// Build the QuestionsAndAnswers payload from workflow state records
	qas := make([]*pb.QuestionAndAnswer, 0, len(input.Evaluations))
	for _, eval := range input.Evaluations {
		qa := &pb.QuestionAndAnswer{
			QuestionId:   eval.QuestionID,
			QuestionText: getQuestionTextByID(input.Questions, eval.QuestionID),
			AnswerText:   eval.AnswerText,
			Score:        eval.Score,
		}
		qas = append(qas, qa)
	}

	req := &pb.SessionSummaryRequest{
		SessionId:           input.SessionID,
		QuestionsAndAnswers: qas,
	}

	// Attach language preference metadata to gRPC context
	md := buildBilingualMetadata(input.LanguagePreference, "", false, nil)

	resp, err := retryGRPCCall(ctx, span, "GenerateSessionSummary", func(callCtx context.Context) (*pb.SessionSummaryResponse, error) {
		callCtx = metadata.NewOutgoingContext(callCtx, md)
		return a.aiClient.GenerateSessionSummary(callCtx, req)
	})
	if err != nil {
		span.RecordError(err)
		span.SetStatus(codes.Error, "GenerateSessionSummary failed after retries")
		return nil, fmt.Errorf("GenerateSessionSummary failed: %w", err)
	}

	span.SetAttributes(
		attribute.Float64("summary.overall_score", float64(resp.GetOverallScore())),
		attribute.String("summary.performance_rating", resp.GetPerformanceRating()),
	)
	span.SetStatus(codes.Ok, "")

	return &SessionSummary{
		OverallScore:        resp.GetOverallScore(),
		PerformanceRating:   resp.GetPerformanceRating(),
		SummaryText:         resp.GetSummaryText(),
		Strengths:           resp.GetStrengths(),
		AreasForImprovement: resp.GetAreasForImprovement(),
		Recommendations:     resp.GetRecommendations(),
	}, nil
}

// EmitQuestionGeneratedInput is the input for the EmitQuestionGenerated activity.
type EmitQuestionGeneratedInput struct {
	SessionID          string `json:"sessionId"`
	UserID             string `json:"userId"`
	QuestionID         string `json:"questionId"`
	QuestionText       string `json:"questionText"`
	Topic              string `json:"topic"`
	CurrentSubPhase    string `json:"currentSubPhase,omitempty"`    // "cv_discovery", "warm_up", "structured"
	LanguagePreference string `json:"languagePreference,omitempty"` // "en" or "vi"
}

// EmitQuestionGenerated is a Temporal activity that publishes a workflow.question_generated
// event to Kafka when a question is successfully generated.
func (a *InterviewActivities) EmitQuestionGenerated(ctx context.Context, input EmitQuestionGeneratedInput) error {
	ctx, span := tracing.StartActivitySpan(ctx, "workflow.activity.emit_question_generated", input.SessionID,
		attribute.String("questionId", input.QuestionID),
	)
	defer span.End()

	if a.kafkaProducer == nil {
		log.Printf("[EmitQuestionGenerated] No Kafka producer configured, skipping: sessionId=%s", input.SessionID)
		span.SetStatus(codes.Ok, "no producer configured")
		return nil
	}

	if err := a.kafkaProducer.PublishQuestionGenerated(ctx, input.SessionID, input.UserID, input.QuestionID, input.QuestionText, input.Topic, input.CurrentSubPhase, input.LanguagePreference); err != nil {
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
		QuestionID:             input.QuestionID,
		QuestionIndex:          input.QuestionIndex,
		Score:                  input.Score,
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

	if err := a.kafkaProducer.PublishWorkflowStepFailed(ctx, event.WorkflowID, event.Step, event.Error, event.CurrentSubPhase, event.LanguagePreference); err != nil {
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

	// Build scores as a simple slice of {questionId, score} maps
	scores := make([]map[string]interface{}, 0, len(input.Scores))
	for _, s := range input.Scores {
		scores = append(scores, map[string]interface{}{
			"questionId": s.QuestionID,
			"score":      s.Score,
		})
	}

	if err := a.kafkaProducer.PublishSessionCompleted(ctx, input.SessionID, input.Summary, scores, input.CurrentSubPhase, input.LanguagePreference); err != nil {
		span.RecordError(err)
		span.SetStatus(codes.Error, "failed to publish session.completed event")
		return fmt.Errorf("emit session.completed: %w", err)
	}

	span.SetStatus(codes.Ok, "")
	return nil
}

// buildBilingualMetadata constructs gRPC metadata headers for bilingual interview
// flow fields. These headers are extracted by the AI Service's gRPC servicer to
// determine language preference, interview phase, CV presence, and conversation context.
func buildBilingualMetadata(languagePreference, interviewPhase string, hasCV bool, conversationHistory []ConversationEntry) metadata.MD {
	// Default language preference to "en" if empty
	if languagePreference == "" {
		languagePreference = "en"
	}

	md := metadata.Pairs(
		"x-language-preference", languagePreference,
		"x-has-cv", strconv.FormatBool(hasCV),
	)

	if interviewPhase != "" {
		md.Set("x-interview-phase", interviewPhase)
	}

	if len(conversationHistory) > 0 {
		historyJSON, err := json.Marshal(conversationHistory)
		if err == nil {
			md.Set("x-conversation-history", string(historyJSON))
		}
	}

	return md
}

// getQuestionTextByID looks up question text by ID from a slice of QuestionRecords.
func getQuestionTextByID(questions []QuestionRecord, questionID string) string {
	for _, q := range questions {
		if q.QuestionID == questionID {
			return q.QuestionText
		}
	}
	return ""
}

// retryGRPCCall executes a gRPC call with retry logic and exponential backoff.
// It retries up to maxRetryAttempts (3) times for transient errors with a
// 30-second deadline per attempt. Each successive retry delay is at least double
// the previous (exponential backoff with coefficient 2.0).
func retryGRPCCall[T any](ctx context.Context, parentSpan trace.Span, methodName string, call func(ctx context.Context) (T, error)) (T, error) {
	var lastErr error
	var zero T

	for attempt := 0; attempt < maxRetryAttempts; attempt++ {
		// Wait before retry (no wait on first attempt)
		if attempt > 0 {
			delay := computeBackoffDelay(attempt)
			parentSpan.AddEvent("retry_attempt", trace.WithAttributes(
				attribute.Int("attempt", attempt+1),
				attribute.String("delay", delay.String()),
			))
			log.Printf("gRPC %s: retry attempt %d/%d after %v delay", methodName, attempt+1, maxRetryAttempts, delay)

			select {
			case <-ctx.Done():
				return zero, fmt.Errorf("context cancelled during retry backoff: %w", ctx.Err())
			case <-time.After(delay):
			}
		}

		// Create a deadline context for this individual call (30 seconds)
		callCtx, cancel := context.WithTimeout(ctx, grpcDeadline)

		// Inject trace context into outgoing gRPC metadata
		callCtx = tracing.InjectTraceContextToGRPC(callCtx)

		result, err := call(callCtx)
		cancel()

		if err == nil {
			if attempt > 0 {
				parentSpan.AddEvent("retry_succeeded", trace.WithAttributes(
					attribute.Int("total_attempts", attempt+1),
				))
			}
			return result, nil
		}

		lastErr = err

		// Only retry on transient errors
		if !isRetryableError(err) {
			parentSpan.AddEvent("non_transient_error", trace.WithAttributes(
				attribute.String("error", err.Error()),
			))
			return zero, fmt.Errorf("%s failed with non-transient error: %w", methodName, err)
		}

		log.Printf("gRPC %s: transient error on attempt %d/%d: %v", methodName, attempt+1, maxRetryAttempts, err)
	}

	return zero, fmt.Errorf("%s failed after %d attempts: %w", methodName, maxRetryAttempts, lastErr)
}

// computeBackoffDelay calculates the delay for a given retry attempt using
// exponential backoff: initialInterval * backoffCoefficient^(attempt-1).
// The maximum delay is capped at 30 seconds.
func computeBackoffDelay(attempt int) time.Duration {
	multiplier := math.Pow(backoffCoefficient, float64(attempt-1))
	delay := time.Duration(float64(initialRetryInterval) * multiplier)
	maxDelay := 30 * time.Second
	if delay > maxDelay {
		delay = maxDelay
	}
	return delay
}

// isRetryableError determines if a gRPC error is transient and worth retrying.
// Transient errors include: Unavailable, DeadlineExceeded, ResourceExhausted, Aborted.
// This supplements the isTransientError in retry.go with additional context handling.
func isRetryableError(err error) bool {
	if err == nil {
		return false
	}
	// Context deadline exceeded is transient (may not parse as gRPC status)
	if err == context.DeadlineExceeded {
		return true
	}
	// Delegate to the shared transient error check
	return isTransientError(err)
}
