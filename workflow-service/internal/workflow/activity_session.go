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
	db, err := getHydrateDB()
	if err != nil {
		return nil, fmt.Errorf("CheckOfflineReady db: %w", err)
	}
	var withAudio, decided int
	var richMediaReady bool
	err = db.QueryRowContext(ctx, `
		SELECT
		  COUNT(*) FILTER (
		    WHERE NULLIF(BTRIM(answer_audio_path), '') IS NOT NULL
		  ),
		  COUNT(*) FILTER (
		    WHERE NULLIF(BTRIM(answer_audio_path), '') IS NOT NULL
		      AND COALESCE(feedback->>'transcript_source', '') IN ('offline', 'live_kept', 'offline_failed', 'llm_adjudicated')
		  ),
			EXISTS (
				SELECT 1 FROM interview_pip_media
				WHERE session_id = $1 AND status = 'ready'
			)
		FROM interview_qa
		WHERE session_id = $1
	`, input.SessionID).Scan(&withAudio, &decided, &richMediaReady)
	if err != nil {
		return nil, fmt.Errorf("CheckOfflineReady query: %w", err)
	}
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
	db, err := getHydrateDB()
	if err != nil {
		return nil, fmt.Errorf("SyncPendingAnswers db: %w", err)
	}
	rows, err := db.QueryContext(ctx, `
		SELECT question_index, COALESCE(answer_text, ''), COALESCE(answer_audio_path, '')
		FROM interview_qa
		WHERE session_id = $1
	`, input.SessionID)
	if err != nil {
		return nil, fmt.Errorf("SyncPendingAnswers query: %w", err)
	}
	defer rows.Close()

	byIndex := map[int]struct {
		text string
		path string
	}{}
	for rows.Next() {
		var qi int
		var text, path string
		if scanErr := rows.Scan(&qi, &text, &path); scanErr != nil {
			return nil, scanErr
		}
		byIndex[qi] = struct {
			text string
			path string
		}{text: text, path: path}
	}
	if err := rows.Err(); err != nil {
		return nil, err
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
	db, err := getHydrateDB()
	if err != nil || db == nil {
		return fmt.Errorf("AppendCrossAnswer db: %w", err)
	}
	excerpt := strings.TrimSpace(input.Excerpt)
	_, err = db.ExecContext(ctx, `
		UPDATE interview_qa
		SET answer_text = CASE
			WHEN NULLIF(BTRIM(COALESCE(answer_text, '')), '') IS NULL THEN $3
			WHEN answer_text = $3
			  OR RIGHT(answer_text, LENGTH($3) + 1) = E'\n' || $3
			THEN answer_text
			ELSE answer_text || E'\n' || $3
		END
		WHERE session_id = $1 AND question_index = $2
	`, input.SessionID, input.QuestionIndex, excerpt)
	if err != nil {
		return fmt.Errorf("AppendCrossAnswer update: %w", err)
	}
	return nil
}
