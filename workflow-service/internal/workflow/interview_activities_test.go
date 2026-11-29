package workflow

import (
	"context"
	"errors"
	"strings"
	"testing"
	"time"

	pb "github.com/ai-interview/generated"
	"go.temporal.io/sdk/temporal"
	"google.golang.org/grpc"
	"google.golang.org/grpc/codes"
	"google.golang.org/grpc/status"
)

// mockAIServiceClient implements pb.AIServiceClient for testing.
type mockAIServiceClient struct {
	generateQuestionFunc       func(ctx context.Context, in *pb.QuestionRequest, opts ...grpc.CallOption) (*pb.QuestionResponse, error)
	evaluateAnswerFunc         func(ctx context.Context, in *pb.EvaluationRequest, opts ...grpc.CallOption) (*pb.EvaluationResponse, error)
	generateSessionSummaryFunc func(ctx context.Context, in *pb.SessionSummaryRequest, opts ...grpc.CallOption) (*pb.SessionSummaryResponse, error)
	routeNextTurnFunc          func(ctx context.Context, in *pb.RouteNextTurnRequest, opts ...grpc.CallOption) (*pb.RouteNextTurnResponse, error)
	evaluateSessionFunc        func(ctx context.Context, in *pb.SessionEvaluationRequest, opts ...grpc.CallOption) (*pb.SessionEvaluationResponse, error)
}

func (m *mockAIServiceClient) GenerateQuestion(ctx context.Context, in *pb.QuestionRequest, opts ...grpc.CallOption) (*pb.QuestionResponse, error) {
	if m.generateQuestionFunc != nil {
		return m.generateQuestionFunc(ctx, in, opts...)
	}
	return &pb.QuestionResponse{}, nil
}

func (m *mockAIServiceClient) EvaluateAnswer(ctx context.Context, in *pb.EvaluationRequest, opts ...grpc.CallOption) (*pb.EvaluationResponse, error) {
	if m.evaluateAnswerFunc != nil {
		return m.evaluateAnswerFunc(ctx, in, opts...)
	}
	return &pb.EvaluationResponse{}, nil
}

func (m *mockAIServiceClient) StreamAudio(ctx context.Context, opts ...grpc.CallOption) (pb.AIService_StreamAudioClient, error) {
	return nil, status.Error(codes.Unimplemented, "not implemented in tests")
}

func (m *mockAIServiceClient) GenerateTTS(ctx context.Context, in *pb.TTSRequest, opts ...grpc.CallOption) (pb.AIService_GenerateTTSClient, error) {
	return nil, status.Error(codes.Unimplemented, "not implemented in tests")
}

func (m *mockAIServiceClient) GenerateSessionSummary(ctx context.Context, in *pb.SessionSummaryRequest, opts ...grpc.CallOption) (*pb.SessionSummaryResponse, error) {
	if m.generateSessionSummaryFunc != nil {
		return m.generateSessionSummaryFunc(ctx, in, opts...)
	}
	return &pb.SessionSummaryResponse{}, nil
}

func (m *mockAIServiceClient) RouteNextTurn(ctx context.Context, in *pb.RouteNextTurnRequest, opts ...grpc.CallOption) (*pb.RouteNextTurnResponse, error) {
	if m.routeNextTurnFunc != nil {
		return m.routeNextTurnFunc(ctx, in, opts...)
	}
	return &pb.RouteNextTurnResponse{
		Action:     "next",
		SpokenText: "Thank you. Let's move on to the next question.",
		Reason:     "mock_default",
	}, nil
}

func (m *mockAIServiceClient) EvaluateSession(ctx context.Context, in *pb.SessionEvaluationRequest, opts ...grpc.CallOption) (*pb.SessionEvaluationResponse, error) {
	if m.evaluateSessionFunc != nil {
		return m.evaluateSessionFunc(ctx, in, opts...)
	}
	return &pb.SessionEvaluationResponse{
		OverallScore:      5,
		PerformanceRating: "average",
		SummaryText:       "mock",
	}, nil
}

func (m *mockAIServiceClient) GenerateInvitationEmailDrafts(ctx context.Context, in *pb.InvitationEmailDraftRequest, opts ...grpc.CallOption) (*pb.InvitationEmailDraftResponse, error) {
	return &pb.InvitationEmailDraftResponse{}, nil
}

func (m *mockAIServiceClient) GenerateMailContent(ctx context.Context, in *pb.MailContentRequest, opts ...grpc.CallOption) (*pb.MailContentResponse, error) {
	return &pb.MailContentResponse{}, nil
}

func (m *mockAIServiceClient) GenerateMailDesign(ctx context.Context, in *pb.MailDesignRequest, opts ...grpc.CallOption) (*pb.MailDesignResponse, error) {
	return &pb.MailDesignResponse{}, nil
}

func (m *mockAIServiceClient) TranslateTexts(ctx context.Context, in *pb.TranslateTextsRequest, opts ...grpc.CallOption) (*pb.TranslateTextsResponse, error) {
	return &pb.TranslateTextsResponse{}, nil
}

func TestGenerateQuestion_Success(t *testing.T) {
	mock := &mockAIServiceClient{
		generateQuestionFunc: func(ctx context.Context, in *pb.QuestionRequest, opts ...grpc.CallOption) (*pb.QuestionResponse, error) {
			return &pb.QuestionResponse{
				QuestionId:      "q-001",
				QuestionText:    "Tell me about your Go experience.",
				Topic:           "programming",
				DifficultyLevel: "medium",
			}, nil
		},
	}

	activities := NewInterviewActivitiesWithClient(mock, nil)

	result, err := activities.GenerateQuestion(context.Background(), GenerateQuestionInput{
		SessionID:     "session-123",
		JDID:          "jd-456",
		CVID:          "cv-789",
		QuestionIndex: 0,
	})

	if err != nil {
		t.Fatalf("expected no error, got: %v", err)
	}
	if result.QuestionID != "q-001" {
		t.Errorf("expected QuestionID 'q-001', got '%s'", result.QuestionID)
	}
	if result.QuestionText != "Tell me about your Go experience." {
		t.Errorf("expected QuestionText mismatch, got '%s'", result.QuestionText)
	}
	if result.Topic != "programming" {
		t.Errorf("expected Topic 'programming', got '%s'", result.Topic)
	}
	if result.DifficultyLevel != "medium" {
		t.Errorf("expected DifficultyLevel 'medium', got '%s'", result.DifficultyLevel)
	}
}

// Transient AI failures are attempted once per activity attempt and returned
// as retryable errors: Temporal's RetryPolicy is the single retry layer.
func TestGenerateQuestion_TransientErrorLeftToTemporalRetry(t *testing.T) {
	callCount := 0
	mock := &mockAIServiceClient{
		generateQuestionFunc: func(ctx context.Context, in *pb.QuestionRequest, opts ...grpc.CallOption) (*pb.QuestionResponse, error) {
			callCount++
			return nil, status.Error(codes.Unavailable, "service temporarily unavailable")
		},
	}

	activities := NewInterviewActivitiesWithClient(mock, nil)

	_, err := activities.GenerateQuestion(context.Background(), GenerateQuestionInput{
		SessionID:     "session-retry",
		JDID:          "jd-456",
		QuestionIndex: 0,
	})

	if err == nil {
		t.Fatal("expected transient error to surface for Temporal retry")
	}
	if callCount != 1 {
		t.Errorf("expected exactly 1 in-activity attempt, got %d", callCount)
	}
	var appErr *temporal.ApplicationError
	if errors.As(err, &appErr) && appErr.NonRetryable() {
		t.Fatalf("transient error must stay retryable, got non-retryable: %v", err)
	}
}

func TestGenerateQuestion_ResourceExhaustedSizeLimitIsPermanent(t *testing.T) {
	mock := &mockAIServiceClient{
		generateQuestionFunc: func(ctx context.Context, in *pb.QuestionRequest, opts ...grpc.CallOption) (*pb.QuestionResponse, error) {
			return nil, status.Error(codes.ResourceExhausted, "grpc: received message larger than max (9000 vs. 8192)")
		},
	}

	activities := NewInterviewActivitiesWithClient(mock, nil)

	_, err := activities.GenerateQuestion(context.Background(), GenerateQuestionInput{
		SessionID:     "session-fail",
		JDID:          "jd-456",
		QuestionIndex: 0,
	})

	var appErr *temporal.ApplicationError
	if !errors.As(err, &appErr) || !appErr.NonRetryable() {
		t.Fatalf("size-limit ResourceExhausted must be non-retryable, got %v", err)
	}
}

func TestGenerateQuestion_NoRetryOnNonTransientError(t *testing.T) {
	callCount := 0
	mock := &mockAIServiceClient{
		generateQuestionFunc: func(ctx context.Context, in *pb.QuestionRequest, opts ...grpc.CallOption) (*pb.QuestionResponse, error) {
			callCount++
			return nil, status.Error(codes.InvalidArgument, "bad request")
		},
	}

	activities := NewInterviewActivitiesWithClient(mock, nil)

	_, err := activities.GenerateQuestion(context.Background(), GenerateQuestionInput{
		SessionID:     "session-nonretry",
		JDID:          "jd-456",
		QuestionIndex: 0,
	})

	if err == nil {
		t.Fatal("expected error for non-transient failure, got nil")
	}
	if callCount != 1 {
		t.Errorf("expected 1 attempt (no retry for non-transient), got %d", callCount)
	}
	var appErr *temporal.ApplicationError
	if !errors.As(err, &appErr) || !appErr.NonRetryable() {
		t.Fatalf("expected non-retryable application error, got %v", err)
	}
}

func TestEvaluateAnswer_Success(t *testing.T) {
	mock := &mockAIServiceClient{
		evaluateAnswerFunc: func(ctx context.Context, in *pb.EvaluationRequest, opts ...grpc.CallOption) (*pb.EvaluationResponse, error) {
			return &pb.EvaluationResponse{
				Score:                  8.5,
				Strengths:              []string{"clear communication", "technical depth"},
				Weaknesses:             []string{"could provide more examples"},
				ImprovementSuggestions: []string{"use STAR method"},
				FollowUpSuggestion:     "Can you give a specific example?",
			}, nil
		},
	}

	activities := NewInterviewActivitiesWithClient(mock, nil)

	result, err := activities.EvaluateAnswer(context.Background(), EvaluateAnswerInput{
		SessionID:    "session-123",
		QuestionID:   "q-001",
		QuestionText: "Tell me about Go.",
		AnswerText:   "I love Go for its simplicity.",
		JDID:         "jd-456",
	})

	if err != nil {
		t.Fatalf("expected no error, got: %v", err)
	}
	if result.Score != 8.5 {
		t.Errorf("expected score 8.5, got %f", result.Score)
	}
	if result.QuestionID != "q-001" {
		t.Errorf("expected QuestionID 'q-001', got '%s'", result.QuestionID)
	}
	if result.AnswerText != "I love Go for its simplicity." {
		t.Errorf("expected AnswerText preserved, got '%s'", result.AnswerText)
	}
	if len(result.Strengths) != 2 {
		t.Errorf("expected 2 strengths, got %d", len(result.Strengths))
	}
	if result.FollowUpSuggestion != "Can you give a specific example?" {
		t.Errorf("expected follow-up suggestion mismatch")
	}
}

func TestEvaluateAnswer_FoldsCampaignExpectedAnswerIntoJD(t *testing.T) {
	campaignRubric := "Campaign override: cover Kafka consumer lag and rebalance."
	var sawJD string
	mock := &mockAIServiceClient{
		evaluateAnswerFunc: func(ctx context.Context, in *pb.EvaluationRequest, opts ...grpc.CallOption) (*pb.EvaluationResponse, error) {
			sawJD = in.GetJobDescriptionText()
			return &pb.EvaluationResponse{Score: 7.0}, nil
		},
	}

	activities := NewInterviewActivitiesWithClient(mock, nil)
	_, err := activities.EvaluateAnswer(context.Background(), EvaluateAnswerInput{
		SessionID:          "session-123",
		QuestionID:         "q-001",
		QuestionText:       "Explain Kafka.",
		AnswerText:         "We use consumer groups.",
		JDID:               "jd-456",
		JobDescriptionText: "Backend role JD",
		ExpectedAnswer:     campaignRubric,
		QuestionIndex:      1,
	})
	if err != nil {
		t.Fatalf("expected no error, got: %v", err)
	}
	if !strings.Contains(sawJD, "Backend role JD") {
		t.Fatalf("JD missing from eval context: %q", sawJD)
	}
	if !strings.Contains(sawJD, expectedAnswerRubricMarker) || !strings.Contains(sawJD, campaignRubric) {
		t.Fatalf("campaign expected answer not folded into eval context: %q", sawJD)
	}
}

func TestGenerateSessionSummary_Success(t *testing.T) {
	mock := &mockAIServiceClient{
		generateSessionSummaryFunc: func(ctx context.Context, in *pb.SessionSummaryRequest, opts ...grpc.CallOption) (*pb.SessionSummaryResponse, error) {
			if in.SessionId != "session-123" {
				t.Errorf("expected sessionId 'session-123', got '%s'", in.SessionId)
			}
			if len(in.QuestionsAndAnswers) != 2 {
				t.Errorf("expected 2 QA pairs, got %d", len(in.QuestionsAndAnswers))
			}
			return &pb.SessionSummaryResponse{
				SessionId:           "session-123",
				OverallScore:        7.5,
				PerformanceRating:   "good",
				SummaryText:         "Strong candidate with good technical skills.",
				Strengths:           []string{"communication", "problem-solving"},
				AreasForImprovement: []string{"depth of answers"},
				Recommendations:     []string{"practice more examples"},
			}, nil
		},
	}

	activities := NewInterviewActivitiesWithClient(mock, nil)

	result, err := activities.GenerateSessionSummary(context.Background(), GenerateSessionSummaryInput{
		SessionID: "session-123",
		Evaluations: []EvaluationRecord{
			{QuestionID: "q-001", AnswerText: "Answer 1", Score: 8.0},
			{QuestionID: "q-002", AnswerText: "Answer 2", Score: 7.0},
		},
		Questions: []QuestionRecord{
			{QuestionID: "q-001", QuestionText: "Question 1"},
			{QuestionID: "q-002", QuestionText: "Question 2"},
		},
	})

	if err != nil {
		t.Fatalf("expected no error, got: %v", err)
	}
	if result.OverallScore != 7.5 {
		t.Errorf("expected score 7.5, got %f", result.OverallScore)
	}
	if result.PerformanceRating != "good" {
		t.Errorf("expected rating 'good', got '%s'", result.PerformanceRating)
	}
	if len(result.Strengths) != 2 {
		t.Errorf("expected 2 strengths, got %d", len(result.Strengths))
	}
	if len(result.Recommendations) != 1 {
		t.Errorf("expected 1 recommendation, got %d", len(result.Recommendations))
	}
}

func TestGRPCDeadline_EnforcedPerCall(t *testing.T) {
	callCount := 0
	mock := &mockAIServiceClient{
		generateQuestionFunc: func(ctx context.Context, in *pb.QuestionRequest, opts ...grpc.CallOption) (*pb.QuestionResponse, error) {
			callCount++
			// Verify that a deadline was set on the call context
			deadline, ok := ctx.Deadline()
			if !ok {
				t.Error("expected deadline to be set on call context")
			} else {
				// Live-turn calls use liveCallDeadline (~15s) from now
				remaining := time.Until(deadline)
				if remaining > liveCallDeadline+time.Second || remaining < liveCallDeadline-2*time.Second {
					t.Errorf("expected ~%v deadline, got remaining: %v", liveCallDeadline, remaining)
				}
			}
			return &pb.QuestionResponse{
				QuestionId:   "q-deadline",
				QuestionText: "Deadline test",
			}, nil
		},
	}

	activities := NewInterviewActivitiesWithClient(mock, nil)

	_, err := activities.GenerateQuestion(context.Background(), GenerateQuestionInput{
		SessionID:     "session-deadline",
		JDID:          "jd-456",
		QuestionIndex: 0,
	})

	if err != nil {
		t.Fatalf("expected no error, got: %v", err)
	}
	if callCount != 1 {
		t.Errorf("expected 1 call, got %d", callCount)
	}
}

// The per-call deadline never outlives the caller's (activity) deadline.
func TestGRPCDeadline_CappedByActivityDeadline(t *testing.T) {
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	var remaining time.Duration
	mock := &mockAIServiceClient{
		routeNextTurnFunc: func(ctx context.Context, in *pb.RouteNextTurnRequest, opts ...grpc.CallOption) (*pb.RouteNextTurnResponse, error) {
			deadline, _ := ctx.Deadline()
			remaining = time.Until(deadline)
			return &pb.RouteNextTurnResponse{Action: "next", SpokenText: "ok"}, nil
		},
	}
	activities := NewInterviewActivitiesWithClient(mock, nil)
	if _, err := activities.RouteNextTurn(ctx, RouteNextTurnInput{SessionID: "s", LanguagePreference: "en", AnswerText: "hi"}); err != nil {
		t.Fatalf("RouteNextTurn: %v", err)
	}
	if remaining > 4*time.Second+100*time.Millisecond {
		t.Fatalf("call deadline %v should leave headroom under the 5s caller deadline", remaining)
	}
}

func TestIsPermanentGRPCError(t *testing.T) {
	tests := []struct {
		name     string
		err      error
		expected bool
	}{
		{"nil error", nil, false},
		{"Unavailable", status.Error(codes.Unavailable, "down"), false},
		{"DeadlineExceeded", status.Error(codes.DeadlineExceeded, "timeout"), false},
		{"ResourceExhausted throttled", status.Error(codes.ResourceExhausted, "throttled"), false},
		{"ResourceExhausted size", status.Error(codes.ResourceExhausted, "trying to send message larger than max"), true},
		{"Aborted", status.Error(codes.Aborted, "aborted"), false},
		{"Internal", status.Error(codes.Internal, "internal"), false},
		{"InvalidArgument", status.Error(codes.InvalidArgument, "bad input"), true},
		{"FailedPrecondition", status.Error(codes.FailedPrecondition, "no"), true},
		{"Unimplemented", status.Error(codes.Unimplemented, "no"), true},
		{"PermissionDenied", status.Error(codes.PermissionDenied, "denied"), true},
		{"context.DeadlineExceeded", context.DeadlineExceeded, false},
	}

	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			result := isPermanentGRPCError(tt.err)
			if result != tt.expected {
				t.Errorf("isPermanentGRPCError(%v) = %v, expected %v", tt.err, result, tt.expected)
			}
		})
	}
}

func TestEmitWorkflowStepFailed_Success(t *testing.T) {
	activities := NewInterviewActivitiesWithClient(&mockAIServiceClient{}, nil)

	err := activities.EmitWorkflowStepFailed(context.Background(), WorkflowStepFailedEvent{
		WorkflowID: "wf-123",
		SessionID:  "session-123",
		Step:       "GenerateQuestion",
		Phase:      "greeting",
		Error:      "AI service unavailable",
		Timestamp:  "2024-01-01T00:00:00Z",
	})

	if err != nil {
		t.Fatalf("expected no error, got: %v", err)
	}
}

func TestRouteNextTurn_Success(t *testing.T) {
	mock := &mockAIServiceClient{
		routeNextTurnFunc: func(ctx context.Context, in *pb.RouteNextTurnRequest, opts ...grpc.CallOption) (*pb.RouteNextTurnResponse, error) {
			if in.GetLanguagePreference() != "vi" {
				t.Errorf("expected language vi, got %s", in.GetLanguagePreference())
			}
			if in.GetEncourageCount() != 0 {
				t.Errorf("activity must receive read-only counts, got encourage=%d", in.GetEncourageCount())
			}
			if in.GetAnswerText() != "" || in.GetConversationalContext() != "candidate mentioned React" || in.GetContextSource() != "partial_fallback" {
				t.Errorf("partial fallback must remain separate from official answer: answer=%q context=%q source=%q", in.GetAnswerText(), in.GetConversationalContext(), in.GetContextSource())
			}
			return &pb.RouteNextTurnResponse{
				Action:     "clarify",
				SpokenText: "Bạn có thể nêu ví dụ cụ thể hơn không?",
				Reason:     "vague",
			}, nil
		},
	}
	activities := NewInterviewActivitiesWithClient(mock, nil)

	result, err := activities.RouteNextTurn(context.Background(), RouteNextTurnInput{
		SessionID:             "session-1",
		LanguagePreference:    "vi",
		CurrentQuestionText:   "Kể về dự án gần đây.",
		AnswerText:            "",
		ConversationalContext: "candidate mentioned React",
		ContextSource:         "partial_fallback",
		ContextConfidence:     0.62,
		EncourageCount:        0,
		ClarifyCount:          0,
	})
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	if result.Action != "clarify" {
		t.Fatalf("action=%s want clarify", result.Action)
	}
	if result.SpokenText == "" {
		t.Fatal("expected spoken text")
	}
}

func TestRouteNextTurn_InvalidActionFails(t *testing.T) {
	mock := &mockAIServiceClient{
		routeNextTurnFunc: func(ctx context.Context, in *pb.RouteNextTurnRequest, opts ...grpc.CallOption) (*pb.RouteNextTurnResponse, error) {
			return &pb.RouteNextTurnResponse{
				Action:     "score",
				SpokenText: "You scored 9.",
			}, nil
		},
	}
	activities := NewInterviewActivitiesWithClient(mock, nil)

	_, err := activities.RouteNextTurn(context.Background(), RouteNextTurnInput{
		SessionID:          "session-1",
		LanguagePreference: "en",
		// Non-silent: a silent turn is answered by the deterministic ladder
		// without calling the AI service.
		AnswerText: "I built a payments service.",
	})
	if err == nil {
		t.Fatal("invalid action should fail the activity")
	}
	var appErr *temporal.ApplicationError
	if !errors.As(err, &appErr) || !appErr.NonRetryable() {
		t.Fatalf("invalid action should be non-retryable, got %v", err)
	}
}

func TestNewInterviewActivitiesWithClient(t *testing.T) {
	mock := &mockAIServiceClient{}
	activities := NewInterviewActivitiesWithClient(mock, nil)

	if activities == nil {
		t.Fatal("expected non-nil InterviewActivities")
	}
	if activities.aiClient == nil {
		t.Error("expected non-nil aiClient")
	}
	if activities.conn != nil {
		t.Error("expected nil conn when using client directly")
	}

	// Close should be safe on nil conn
	err := activities.Close()
	if err != nil {
		t.Errorf("Close on nil conn should not error, got: %v", err)
	}
}

// The greeting turn carries the company and position looked up from the
// session; non-greeting turns never do (and never query for them).
func TestGenerateQuestion_GreetingCarriesCompanyAndPosition(t *testing.T) {
	var got *pb.QuestionRequest
	mock := &mockAIServiceClient{
		generateQuestionFunc: func(ctx context.Context, in *pb.QuestionRequest, opts ...grpc.CallOption) (*pb.QuestionResponse, error) {
			got = in
			return &pb.QuestionResponse{QuestionId: "g", QuestionText: "hi", Topic: "greeting"}, nil
		},
	}
	store := &fakeStore{greetCompany: "Example Corp", greetPosition: "Backend Engineer", greetFound: true}
	a := NewInterviewActivitiesWithClient(mock, nil).withStore(store)

	if _, err := a.GenerateQuestion(context.Background(), GenerateQuestionInput{SessionID: "s1", IsGreeting: true}); err != nil {
		t.Fatalf("greeting: %v", err)
	}
	if got.GetCompanyName() != "Example Corp" || got.GetPositionTitle() != "Backend Engineer" {
		t.Fatalf("greeting request = company %q position %q", got.GetCompanyName(), got.GetPositionTitle())
	}

	store.calls = nil
	if _, err := a.GenerateQuestion(context.Background(), GenerateQuestionInput{SessionID: "s1", QuestionIndex: 1}); err != nil {
		t.Fatalf("question: %v", err)
	}
	if got.GetCompanyName() != "" || got.GetPositionTitle() != "" {
		t.Fatalf("non-greeting request must not carry greeting context: %q / %q", got.GetCompanyName(), got.GetPositionTitle())
	}
	for _, c := range store.calls {
		if c == "GreetingContext" {
			t.Fatal("GreetingContext queried for a non-greeting turn")
		}
	}
}

// A failing lookup must not break the greeting: it goes out without context.
func TestGenerateQuestion_GreetingContextFailureIsSoft(t *testing.T) {
	var got *pb.QuestionRequest
	mock := &mockAIServiceClient{
		generateQuestionFunc: func(ctx context.Context, in *pb.QuestionRequest, opts ...grpc.CallOption) (*pb.QuestionResponse, error) {
			got = in
			return &pb.QuestionResponse{QuestionId: "g", QuestionText: "hi", Topic: "greeting"}, nil
		},
	}
	store := &fakeStore{greetErr: errors.New("db down")}
	a := NewInterviewActivitiesWithClient(mock, nil).withStore(store)
	if _, err := a.GenerateQuestion(context.Background(), GenerateQuestionInput{SessionID: "s1", IsGreeting: true}); err != nil {
		t.Fatalf("greeting must survive a lookup failure: %v", err)
	}
	if got.GetCompanyName() != "" || got.GetPositionTitle() != "" {
		t.Fatalf("expected empty context, got %q / %q", got.GetCompanyName(), got.GetPositionTitle())
	}
}
