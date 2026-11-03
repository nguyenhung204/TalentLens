package workflow

import (
	"context"
	"strings"

	pb "github.com/ai-interview/generated"
	"github.com/ai-interview/workflow-service/internal/tracing"
	"go.opentelemetry.io/otel/attribute"
	"go.opentelemetry.io/otel/codes"
	"google.golang.org/grpc/metadata"
)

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
		JobDescriptionText: input.JobDescriptionText,
		Competencies:       input.Competencies,
	}

	// Always soft-hydrate: fill JD/competencies when missing, and resolve the
	// campaign/invite expected answer for this QuestionIndex (not bank samples).
	hydrated, herr := hydrateSessionContextWith(ctx, a.db(), input.JDID, "", input.SessionID, input.QuestionIndex)
	if herr == nil && hydrated != nil {
		if req.JobDescriptionText == "" {
			req.JobDescriptionText = hydrated.JobDescriptionText
		}
		if len(req.Competencies) == 0 {
			req.Competencies = hydrated.Competencies
		}
		if strings.TrimSpace(input.ExpectedAnswer) == "" {
			input.ExpectedAnswer = hydrated.ExpectedAnswer
		}
	}
	req.JobDescriptionText = AppendExpectedAnswerRubric(
		req.JobDescriptionText,
		input.ExpectedAnswer,
	)

	// Attach language preference metadata to gRPC context
	md := buildBilingualMetadata(input.LanguagePreference, "", false, nil)

	resp, err := callAIService(ctx, span, "EvaluateAnswer", evalCallDeadline, func(callCtx context.Context) (*pb.EvaluationResponse, error) {
		callCtx = metadata.NewOutgoingContext(callCtx, md)
		return a.aiClient.EvaluateAnswer(callCtx, req)
	})
	if err != nil {
		span.RecordError(err)
		span.SetStatus(codes.Error, "EvaluateAnswer failed")
		return nil, err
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
		AnswerSummary:          resp.GetAnswerSummary(),
		ExpectedAnswerFit:      resp.GetExpectedAnswerFit(),
		SemanticMatch:          semanticMatchToMap(resp.GetSemanticMatch()),
	}, nil
}

func semanticMatchToMap(sm *pb.SemanticMatch) map[string]any {
	if sm == nil {
		return nil
	}
	return map[string]any{
		"matched_concepts": sm.GetMatchedConcepts(),
		"missing_concepts": sm.GetMissingConcepts(),
		"hr_notes":         sm.GetHrNotes(),
	}
}
