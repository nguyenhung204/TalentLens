package workflow

import (
	"context"
	"encoding/json"
	"fmt"
	"log"
	"math"
	"os"
	"strconv"
	"strings"
	"time"
	"unicode/utf16"

	pb "github.com/ai-interview/generated"
	"github.com/ai-interview/workflow-service/internal/kafka"
	"github.com/ai-interview/workflow-service/internal/tracing"
	"go.opentelemetry.io/otel/attribute"
	"go.opentelemetry.io/otel/codes"
	"go.opentelemetry.io/otel/trace"
	"go.temporal.io/sdk/activity"
	"google.golang.org/grpc"
	"google.golang.org/grpc/metadata"
)

const (
	// defaultAIServiceURL is the default address for the AI Service gRPC endpoint.
	defaultAIServiceURL = "ai-service:50051"

	// grpcDeadline is the per-call deadline for gRPC calls to the AI Service.
	// EvaluateAnswer / summary can wait on slower LLM providers; keep above
	// typical Flash latency but under Temporal StartToClose for those activities.
	grpcDeadline = 90 * time.Second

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
		SessionId:          input.SessionID,
		QuestionIndex:      int32(input.QuestionIndex),
		JobDescriptionText: input.JobDescriptionText,
		Competencies:       input.Competencies,
		CvData:             parseCVDataJSON(input.CvDataJSON),
		IsGreeting:         input.IsGreeting,
	}

	// Always soft-hydrate from Postgres so HR-prescribed campaign/invite
	// questions are used even when JD/CV text was already supplied.
	hydrated, herr := HydrateSessionContext(ctx, input.JDID, input.CVID, input.SessionID, input.QuestionIndex)
	hrPrescribed := false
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

	resp, err := retryGRPCCall(ctx, span, "GenerateQuestion", func(callCtx context.Context) (*pb.QuestionResponse, error) {
		callCtx = metadata.NewOutgoingContext(callCtx, md)
		return a.aiClient.GenerateQuestion(callCtx, req)
	})
	if err != nil {
		// HR bank must not depend on AI availability — return prescribed text.
		if hrPrescribed && hydrated != nil && hydrated.QuestionText != "" {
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
			persistExpectedConcepts(ctx, input.SessionID, rec)
			return rec, nil
		}
		span.RecordError(err)
		span.SetStatus(codes.Error, "GenerateQuestion failed after retries")
		return nil, fmt.Errorf("GenerateQuestion failed: %w", err)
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
	persistExpectedConcepts(ctx, input.SessionID, rec)
	return rec, nil
}

// persistExpectedConcepts writes GenerateQuestion rubric onto interview_qa.
// Best-effort: Temporal remains source of truth if Postgres is unavailable.
func persistExpectedConcepts(ctx context.Context, sessionID string, rec *QuestionRecord) {
	if rec == nil || sessionID == "" || rec.QuestionIndex <= 0 || len(rec.ExpectedConcepts) == 0 {
		return
	}
	db, err := getHydrateDB()
	if err != nil || db == nil {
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
	_, err = db.ExecContext(ctx, `
		INSERT INTO interview_qa (session_id, question_index, question_text, expected_concepts)
		VALUES ($1, $2, $3, $4::jsonb)
		ON CONFLICT (session_id, question_index)
		DO UPDATE SET
			expected_concepts = CASE
				WHEN interview_qa.expected_concepts IS NULL
				  OR interview_qa.expected_concepts = '[]'::jsonb
				THEN EXCLUDED.expected_concepts
				ELSE interview_qa.expected_concepts
			END,
			question_text = CASE
				WHEN NULLIF(BTRIM(COALESCE(interview_qa.question_text, '')), '') IS NULL
				THEN EXCLUDED.question_text
				ELSE interview_qa.question_text
			END
	`, sessionID, rec.QuestionIndex, questionText, string(payload))
	if err != nil {
		log.Printf("[GenerateQuestion] persist expected_concepts failed: session=%s q=%d err=%v",
			sessionID, rec.QuestionIndex, err)
	}
}

// RouteNextTurn calls the AI Service to decide encourage | clarify | redirect | confirm | follow_up | next.
// Pure I/O: does not mutate workflow state or counters.
func (a *InterviewActivities) RouteNextTurn(ctx context.Context, input RouteNextTurnInput) (*RouteNextTurnResult, error) {
	ctx, span := tracing.StartActivitySpan(ctx, "workflow.activity.route_next_turn", input.SessionID)
	defer span.End()

	span.SetAttributes(
		attribute.String("activity.language_preference", input.LanguagePreference),
		attribute.Int("activity.encourage_count", input.EncourageCount),
		attribute.Int("activity.clarify_count", input.ClarifyCount),
	)

	jdText := input.JobDescriptionText
	cvSummary := input.CvSummary
	if jdText == "" || cvSummary == "" {
		hydrated, herr := HydrateSessionContext(ctx, input.JDID, input.CVID, input.SessionID, 0)
		if herr == nil && hydrated != nil {
			if jdText == "" {
				jdText = hydrated.JobDescriptionText
			}
			if cvSummary == "" && hydrated.CvDataJSON != "" {
				// Keep full JSON for keyword extract; PrepareRouteContext shortens.
				cvSummary = hydrated.CvDataJSON
			}
		}
	}

	historyInput := input.ConversationHistory
	historyInput, jdText, cvSummary = PrepareRouteContext(input.SessionID, historyInput, jdText, cvSummary)

	history := make([]*pb.ConversationTurn, 0, len(historyInput))
	for _, entry := range historyInput {
		role := entry.Role
		if role == "interviewer" {
			role = "assistant"
		}
		history = append(history, &pb.ConversationTurn{
			Role:       role,
			Text:       entry.Text,
			Source:     entry.Source,
			Confidence: entry.Confidence,
		})
	}

	prev := make([]*pb.PreviousTopic, 0, len(input.PreviousTopics))
	for _, topic := range input.PreviousTopics {
		prev = append(prev, &pb.PreviousTopic{
			QuestionIndex:    int32(topic.QuestionIndex),
			QuestionText:     topic.QuestionText,
			ExpectedConcepts: append([]string(nil), topic.ExpectedConcepts...),
			AnswerSoFar:      topic.AnswerSoFar,
		})
	}

	req := &pb.RouteNextTurnRequest{
		SessionId:                input.SessionID,
		LanguagePreference:       input.LanguagePreference,
		CurrentQuestionText:      input.CurrentQuestionText,
		AnswerText:               input.AnswerText,
		ConversationalContext:    input.ConversationalContext,
		ContextSource:            input.ContextSource,
		ContextConfidence:        input.ContextConfidence,
		ConversationHistory:      history,
		JobDescriptionText:       jdText,
		CvSummary:                cvSummary,
		EncourageCount:           int32(input.EncourageCount),
		ClarifyCount:             int32(input.ClarifyCount),
		ConsecutiveRedirectCount: int32(input.ConsecutiveRedirects),
		ExpectedConcepts:         append([]string(nil), input.ExpectedConcepts...),
		PreviousTopics:           prev,
		FollowUpDepth:            int32(input.FollowUpDepth),
		MaxFollowUpDepth:         int32(input.MaxFollowUpDepth),
		ExploredTopics:           append([]string(nil), input.ExploredTopics...),
		ConceptsCovered:          append([]string(nil), input.ConceptsCovered...),
		PendingConfirmTopic:      input.PendingConfirmTopic,
	}

	// Soft short-circuit: second consecutive off-topic → boundary + next
	// without spending an LLM call (workflow also caps redirect→next).
	if input.ConsecutiveRedirects >= 1 {
		activity.GetLogger(ctx).Info(
			"[slo] consecutive_redirect_cap",
			"sessionId", input.SessionID,
			"consecutiveRedirects", input.ConsecutiveRedirects,
		)
		return &RouteNextTurnResult{
			Action:     "next",
			SpokenText: redirectBarrierSpoken(input.LanguagePreference),
			Reason:     "consecutive_redirect_cap",
		}, nil
	}

	// Tiered silence escalation (no LLM call): first silence defers to the LLM
	// for a natural nudge; the second silence emits a softer "want me to repeat?"
	// nudge; further silence auto-advances so the interview never deadlocks.
	if strings.TrimSpace(input.AnswerText) == "" && strings.TrimSpace(input.ConversationalContext) == "" {
		if act, spoken := resolveSilenceEscalation(
			input.EncourageCount, input.LanguagePreference,
		); act != "" {
			activity.GetLogger(ctx).Info(
				"[slo] silence_escalation",
				"sessionId", input.SessionID,
				"encourageCount", input.EncourageCount,
				"action", act,
			)
			return &RouteNextTurnResult{
				Action:     act,
				SpokenText: spoken,
				Reason:     "silence_tier",
			}, nil
		}
	}

	resp, err := retryGRPCCall(ctx, span, "RouteNextTurn", func(callCtx context.Context) (*pb.RouteNextTurnResponse, error) {
		return a.aiClient.RouteNextTurn(callCtx, req)
	})
	if err != nil {
		span.RecordError(err)
		span.SetStatus(codes.Error, "RouteNextTurn failed after retries")
		return nil, fmt.Errorf("RouteNextTurn failed after retries: %w", err)
	}

	action := strings.ToLower(strings.TrimSpace(resp.GetAction()))
	spoken := strings.TrimSpace(resp.GetSpokenText())
	if !isLiveRouteAction(action) {
		return nil, fmt.Errorf("RouteNextTurn returned invalid action %q", resp.GetAction())
	}
	if spoken == "" {
		if action == "confirm" {
			topic := ""
			if resp.GetFollowUp() != nil {
				topic = resp.GetFollowUp().GetTopic()
			}
			spoken = confirmFallbackSpoken(input.LanguagePreference, topic)
		} else {
			return nil, fmt.Errorf("RouteNextTurn returned empty spoken text for action %q", action)
		}
	}

	hits := make([]OverlapHit, 0, len(resp.GetOverlapHits()))
	for _, hit := range resp.GetOverlapHits() {
		idx := int(hit.GetQuestionIndex())
		excerpt := strings.TrimSpace(hit.GetExcerpt())
		if idx <= 0 {
			continue
		}
		hits = append(hits, OverlapHit{
			QuestionIndex: idx,
			Excerpt:       excerpt,
			Confidence:    hit.GetConfidence(),
			Evidence:      strings.TrimSpace(hit.GetEvidence()),
			IsExplicit:    hit.GetIsExplicit(),
		})
	}

	var candidate TopicCandidate
	if fu := resp.GetFollowUp(); fu != nil {
		candidate = TopicCandidate{
			Topic:      strings.TrimSpace(fu.GetTopic()),
			Confidence: fu.GetConfidence(),
			Evidence:   strings.TrimSpace(fu.GetEvidence()),
			IsExplicit: fu.GetIsExplicit(),
			Source:     strings.TrimSpace(fu.GetSource()),
			Value:      strings.TrimSpace(fu.GetValue()),
		}
	}

	span.SetAttributes(attribute.String("route.action", action))
	span.SetStatus(codes.Ok, "")
	return &RouteNextTurnResult{
		Action:               action,
		SpokenText:           spoken,
		Reason:               resp.GetReason(),
		OverlapHits:          hits,
		FollowUp:             candidate,
		ConceptsCoveredDelta: append([]string(nil), resp.GetConceptsCoveredDelta()...),
		Relevance:            resp.GetRelevance(),
		MissingConcepts:      append([]string(nil), resp.GetMissingConcepts()...),
	}, nil
}

func isLiveRouteAction(action string) bool {
	switch action {
	case "encourage", "clarify", "redirect", "wait", "confirm", "follow_up", "next", "meta":
		return true
	default:
		return false
	}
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
		JobDescriptionText: input.JobDescriptionText,
		Competencies:       input.Competencies,
	}

	// Always soft-hydrate: fill JD/competencies when missing, and resolve the
	// campaign/invite expected answer for this QuestionIndex (not bank samples).
	hydrated, herr := HydrateSessionContext(ctx, input.JDID, "", input.SessionID, input.QuestionIndex)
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
			// gRPC metadata values must be printable ASCII (0x20-0x7E).
			// json.Marshal emits raw UTF-8 for non-ASCII (ellipsis, smart quotes,
			// Vietnamese, etc.) which crashes GenerateQuestion mid-interview.
			md.Set("x-conversation-history", escapeJSONToPrintableASCII(string(historyJSON)))
		}
	}

	return md
}

// escapeJSONToPrintableASCII rewrites non-ASCII runes as JSON \uXXXX escapes so
// the result remains valid JSON and legal gRPC metadata.
func escapeJSONToPrintableASCII(s string) string {
	var b strings.Builder
	b.Grow(len(s) + 16)
	for _, r := range s {
		if r >= 0x20 && r <= 0x7E {
			b.WriteRune(r)
			continue
		}
		if r < 0x10000 {
			fmt.Fprintf(&b, "\\u%04x", r)
			continue
		}
		r1, r2 := utf16.EncodeRune(r)
		fmt.Fprintf(&b, "\\u%04x\\u%04x", r1, r2)
	}
	return b.String()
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

// parseCVDataJSON maps stored CV structured JSON into the AI Service CVData proto.
func parseCVDataJSON(raw string) *pb.CVData {
	if raw == "" || raw == "{}" {
		return nil
	}
	var generic map[string]interface{}
	if err := json.Unmarshal([]byte(raw), &generic); err != nil {
		return &pb.CVData{RawText: raw}
	}
	out := &pb.CVData{RawText: raw}
	if skills, ok := generic["skills"].([]interface{}); ok {
		for _, s := range skills {
			if str, ok := s.(string); ok {
				out.Skills = append(out.Skills, str)
			}
		}
	}
	if exp, ok := generic["experience"].([]interface{}); ok {
		for _, e := range exp {
			switch v := e.(type) {
			case string:
				out.Experience = append(out.Experience, v)
			case map[string]interface{}:
				b, _ := json.Marshal(v)
				out.Experience = append(out.Experience, string(b))
			}
		}
	}
	if edu, ok := generic["education"].([]interface{}); ok {
		for _, e := range edu {
			switch v := e.(type) {
			case string:
				out.Education = append(out.Education, v)
			case map[string]interface{}:
				b, _ := json.Marshal(v)
				out.Education = append(out.Education, string(b))
			}
		}
	}
	return out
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

// EvaluateSession runs one holistic Evidence Hunter pass over the full transcript.
func (a *InterviewActivities) EvaluateSession(ctx context.Context, input EvaluateSessionInput) (*SessionEvaluationResult, error) {
	ctx, span := tracing.StartActivitySpan(ctx, "workflow.activity.evaluate_session", input.SessionID)
	defer span.End()

	jdText := ""
	hydrated, herr := HydrateSessionContext(ctx, input.JDID, "", input.SessionID, 0)
	if herr == nil && hydrated != nil {
		jdText = hydrated.JobDescriptionText
	}

	turns := make([]*pb.SessionEvaluationTurn, 0, len(input.Turns))
	for _, t := range input.Turns {
		expected := t.ExpectedAnswer
		if expected == "" && hydrated != nil {
			idxHydrated, hErr := HydrateSessionContext(ctx, input.JDID, "", input.SessionID, t.QuestionIndex)
			if hErr == nil && idxHydrated != nil {
				expected = idxHydrated.ExpectedAnswer
			}
		}
		turns = append(turns, &pb.SessionEvaluationTurn{
			QuestionIndex:    int32(t.QuestionIndex),
			QuestionId:       t.QuestionID,
			QuestionText:     t.QuestionText,
			AnswerText:       t.AnswerText,
			ExpectedConcepts: append([]string(nil), t.ExpectedConcepts...),
			ExpectedAnswer:   expected,
		})
	}

	req := &pb.SessionEvaluationRequest{
		SessionId:          input.SessionID,
		JobDescriptionText: jdText,
		Turns:              turns,
		LanguagePreference: input.LanguagePreference,
	}
	md := buildBilingualMetadata(input.LanguagePreference, "", false, nil)
	resp, err := retryGRPCCall(ctx, span, "EvaluateSession", func(callCtx context.Context) (*pb.SessionEvaluationResponse, error) {
		callCtx = metadata.NewOutgoingContext(callCtx, md)
		return a.aiClient.EvaluateSession(callCtx, req)
	})
	if err != nil {
		span.RecordError(err)
		span.SetStatus(codes.Error, "EvaluateSession failed after retries")
		return nil, fmt.Errorf("EvaluateSession failed: %w", err)
	}

	coverage := make([]CoverageItem, 0, len(resp.GetCoverage()))
	for _, item := range resp.GetCoverage() {
		coverage = append(coverage, CoverageItem{
			Concept:               item.GetConcept(),
			Status:                item.GetStatus(),
			Quote:                 item.GetQuote(),
			SourceQuestionIndex:   int(item.GetSourceQuestionIndex()),
			AssignedQuestionIndex: int(item.GetAssignedQuestionIndex()),
			StartMs:               item.GetStartMs(),
			EndMs:                 item.GetEndMs(),
		})
	}
	perQ := make([]EvaluationRecord, 0, len(resp.GetPerQuestion()))
	for _, pq := range resp.GetPerQuestion() {
		perQ = append(perQ, EvaluationRecord{
			QuestionID:             pq.GetQuestionId(),
			QuestionIndex:          int(pq.GetQuestionIndex()),
			Score:                  pq.GetScore(),
			AnswerSummary:          pq.GetAnswerSummary(),
			ExpectedAnswerFit:      pq.GetExpectedAnswerFit(),
			SemanticMatch:          semanticMatchToMap(pq.GetSemanticMatch()),
			Strengths:              pq.GetStrengths(),
			Weaknesses:             pq.GetWeaknesses(),
			ImprovementSuggestions: pq.GetImprovementSuggestions(),
		})
	}

	span.SetStatus(codes.Ok, "")
	return &SessionEvaluationResult{
		OverallScore:        resp.GetOverallScore(),
		PerformanceRating:   resp.GetPerformanceRating(),
		SummaryText:         resp.GetSummaryText(),
		Strengths:           resp.GetStrengths(),
		AreasForImprovement: resp.GetAreasForImprovement(),
		Recommendations:     resp.GetRecommendations(),
		Coverage:            coverage,
		PerQuestion:         perQ,
	}, nil
}
