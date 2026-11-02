package workflow

import (
	"context"
	"fmt"
	"strings"

	pb "github.com/ai-interview/generated"
	"github.com/ai-interview/workflow-service/internal/tracing"
	"go.opentelemetry.io/otel/attribute"
	"go.opentelemetry.io/otel/codes"
	"google.golang.org/grpc/metadata"
)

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

	resp, err := callAIService(ctx, span, "GenerateSessionSummary", evalCallDeadline, func(callCtx context.Context) (*pb.SessionSummaryResponse, error) {
		callCtx = metadata.NewOutgoingContext(callCtx, md)
		return a.aiClient.GenerateSessionSummary(callCtx, req)
	})
	if err != nil {
		span.RecordError(err)
		span.SetStatus(codes.Error, "GenerateSessionSummary failed")
		return nil, err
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

// CheckOfflineReady reports whether rich media is ready and every interview_qa
// row with audio has an offline transcript decision.
func (a *InterviewActivities) CheckOfflineReady(ctx context.Context, input CheckOfflineReadyInput) (*OfflineReadyStatus, error) {
	if input.SessionID == "" {
		return &OfflineReadyStatus{Ready: true}, nil
	}
	store := a.db()
	if err := store.Connect(); err != nil {
		return nil, fmt.Errorf("CheckOfflineReady db: %w", err)
	}
	r, err := store.OfflineReadiness(ctx, input.SessionID)
	if err != nil {
		return nil, fmt.Errorf("CheckOfflineReady query: %w", err)
	}
	withAudio, decided, richMediaReady := r.WithAudio, r.Decided, r.RichMediaReady
	ready := richMediaReady && (withAudio == 0 || decided >= withAudio)
	return &OfflineReadyStatus{
		Ready:          ready,
		WithAudio:      withAudio,
		Decided:        decided,
		RichMediaReady: richMediaReady,
	}, nil
}

// SyncPendingAnswers refreshes pending answer text from interview_qa so batch
// EvaluateAnswer uses offline write-back when available.
func (a *InterviewActivities) SyncPendingAnswers(ctx context.Context, input SyncPendingAnswersInput) ([]PendingAnswer, error) {
	if len(input.Pending) == 0 {
		return input.Pending, nil
	}
	store := a.db()
	if err := store.Connect(); err != nil {
		return nil, fmt.Errorf("SyncPendingAnswers db: %w", err)
	}
	answers, err := store.ListAnswers(ctx, input.SessionID)
	if err != nil {
		return nil, fmt.Errorf("SyncPendingAnswers query: %w", err)
	}

	byIndex := map[int]struct {
		text string
		path string
	}{}
	for _, r := range answers {
		byIndex[r.QuestionIndex] = struct {
			text string
			path string
		}{text: r.Text, path: r.AudioPath}
	}

	out := make([]PendingAnswer, len(input.Pending))
	copy(out, input.Pending)
	for i := range out {
		row, ok := byIndex[out[i].QuestionIndex]
		if !ok {
			continue
		}
		if strings.TrimSpace(row.text) != "" {
			out[i].AnswerText = row.text
		}
		if strings.TrimSpace(row.path) != "" {
			out[i].AnswerAudioPath = row.path
		}
	}
	return out, nil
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

// AppendCrossAnswer appends an overlap excerpt onto interview_qa for a prior index.
// Workflow-owned FSM index is unchanged; this is a DB side effect only.
func (a *InterviewActivities) AppendCrossAnswer(ctx context.Context, input AppendCrossAnswerInput) error {
	if input.QuestionIndex <= 0 || strings.TrimSpace(input.Excerpt) == "" || input.SessionID == "" {
		return nil
	}
	store := a.db()
	if err := store.Connect(); err != nil {
		return fmt.Errorf("AppendCrossAnswer db: %w", err)
	}
	excerpt := strings.TrimSpace(input.Excerpt)
	err := store.AppendCrossAnswer(ctx, input.SessionID, input.QuestionIndex, excerpt)
	if err != nil {
		return fmt.Errorf("AppendCrossAnswer update: %w", err)
	}
	return nil
}
