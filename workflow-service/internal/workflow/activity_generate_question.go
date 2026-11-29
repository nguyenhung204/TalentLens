package workflow

import (
	"context"
	"encoding/json"
	"fmt"
	"log"
	"strings"

	pb "github.com/ai-interview/generated"
	"github.com/ai-interview/workflow-service/internal/tracing"
	"go.opentelemetry.io/otel/attribute"
	"go.opentelemetry.io/otel/codes"
	"google.golang.org/grpc/metadata"
)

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
		SessionId:          input.SessionID,
		QuestionIndex:      int32(input.QuestionIndex),
		JobDescriptionText: input.JobDescriptionText,
		Competencies:       input.Competencies,
		CvData:             parseCVDataJSON(input.CvDataJSON),
		IsGreeting:         input.IsGreeting,
	}

	// Always soft-hydrate from Postgres so HR-prescribed campaign/invite
	// questions are used even when JD/CV text was already supplied.
	hydrated, herr := hydrateSessionContextWith(ctx, a.db(), input.JDID, input.CVID, input.SessionID, input.QuestionIndex)
	hrPrescribed := false
	if input.IsGreeting {
		// Soft: a missing company / position falls back to the generic greeting.
		req.CompanyName, req.PositionTitle = a.greetingContext(ctx, input.SessionID)
	}
	if herr == nil && hydrated != nil {
		if req.JobDescriptionText == "" {
			req.JobDescriptionText = hydrated.JobDescriptionText
		}
		if len(req.Competencies) == 0 {
			req.Competencies = hydrated.Competencies
		}
		if !input.IsGreeting && req.CvData == nil {
			req.CvData = parseCVDataJSON(hydrated.CvDataJSON)
		}
		// HR-prescribed: send text + rubric to AI for concept extract (no LLM).
		if !input.IsGreeting && hydrated.QuestionText != "" {
			hrPrescribed = true
			req.PrescribedQuestionText = hydrated.QuestionText
			req.ExpectedAnswer = hydrated.ExpectedAnswer
			req.QuestionSource = hydrated.QuestionSource
		}
	}

	// Attach bilingual interview flow metadata to gRPC context
	md := buildBilingualMetadata(input.LanguagePreference, input.InterviewPhase, input.HasCV, input.ConversationHistory)

	resp, err := callAIService(ctx, span, "GenerateQuestion", liveCallDeadline, func(callCtx context.Context) (*pb.QuestionResponse, error) {
		callCtx = metadata.NewOutgoingContext(callCtx, md)
		return a.aiClient.GenerateQuestion(callCtx, req)
	})
	if err != nil {
		// HR bank must not depend on AI availability — return prescribed text.
		if hrPrescribed && hydrated != nil && hydrated.QuestionText != "" && useHRFallback(ctx, err) {
			span.RecordError(err)
			span.SetStatus(codes.Ok, "hr-question-bank-local-fallback")
			rec := &QuestionRecord{
				QuestionID:       fmt.Sprintf("hr-q-%d", input.QuestionIndex),
				QuestionText:     hydrated.QuestionText,
				Topic:            "hr_prescribed",
				DifficultyLevel:  "medium",
				ExpectedConcepts: nil,
				QuestionIndex:    input.QuestionIndex,
			}
			a.persistExpectedConcepts(ctx, input.SessionID, rec)
			return rec, nil
		}
		span.RecordError(err)
		span.SetStatus(codes.Error, "GenerateQuestion failed")
		return nil, err
	}

	questionID := resp.GetQuestionId()
	if hrPrescribed {
		questionID = fmt.Sprintf("hr-q-%d", input.QuestionIndex)
		span.SetStatus(codes.Ok, "hr-question-bank")
	} else {
		span.SetStatus(codes.Ok, "")
	}

	span.SetAttributes(
		attribute.String("question.generated_id", questionID),
		attribute.String("question.topic", resp.GetTopic()),
		attribute.Int("question.expected_concepts", len(resp.GetExpectedConcepts())),
	)

	rec := &QuestionRecord{
		QuestionID:       questionID,
		QuestionText:     resp.GetQuestionText(),
		Topic:            resp.GetTopic(),
		DifficultyLevel:  resp.GetDifficultyLevel(),
		ExpectedConcepts: append([]string(nil), resp.GetExpectedConcepts()...),
		QuestionIndex:    input.QuestionIndex,
	}
	a.persistExpectedConcepts(ctx, input.SessionID, rec)
	return rec, nil
}

// greetingContext loads the company and position the greeting names. Any
// failure yields empty strings (the AI service then uses the generic greeting).
func (a *InterviewActivities) greetingContext(ctx context.Context, sessionID string) (company, position string) {
	if sessionID == "" {
		return "", ""
	}
	store := a.db()
	if err := store.Connect(); err != nil {
		return "", ""
	}
	company, position, _, err := store.GreetingContext(ctx, sessionID)
	if err != nil {
		log.Printf("[GenerateQuestion] greeting context failed: session=%s err=%v", sessionID, err)
		return "", ""
	}
	return company, position
}

// persistExpectedConcepts writes GenerateQuestion rubric onto interview_qa.
// Best-effort: Temporal remains source of truth if Postgres is unavailable.
func (a *InterviewActivities) persistExpectedConcepts(ctx context.Context, sessionID string, rec *QuestionRecord) {
	if rec == nil || sessionID == "" || rec.QuestionIndex <= 0 || len(rec.ExpectedConcepts) == 0 {
		return
	}
	store := a.db()
	if err := store.Connect(); err != nil {
		return
	}
	payload, err := json.Marshal(rec.ExpectedConcepts)
	if err != nil {
		return
	}
	questionText := strings.TrimSpace(rec.QuestionText)
	if questionText == "" {
		questionText = strings.TrimSpace(rec.Text)
	}
	if questionText == "" {
		questionText = rec.QuestionID
	}
	err = store.UpsertExpectedConcepts(ctx, sessionID, rec.QuestionIndex, questionText, string(payload))
	if err != nil {
		log.Printf("[GenerateQuestion] persist expected_concepts failed: session=%s q=%d err=%v",
			sessionID, rec.QuestionIndex, err)
	}
}
