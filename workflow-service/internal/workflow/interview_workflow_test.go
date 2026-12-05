package workflow

import (
	"context"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/mock"
	"go.temporal.io/sdk/activity"
	"go.temporal.io/sdk/testsuite"
)

// Stub activity functions for registration with proper signatures.
// Must match the actual activity return types (pointers).
func stubGenerateQuestion(ctx context.Context, input GenerateQuestionInput) (*QuestionRecord, error) {
	return &QuestionRecord{}, nil
}
func stubEvaluateAnswer(ctx context.Context, input EvaluateAnswerInput) (*EvaluationRecord, error) {
	return &EvaluationRecord{}, nil
}
func stubEvaluateSession(ctx context.Context, input EvaluateSessionInput) (*SessionEvaluationResult, error) {
	return nil, assert.AnError
}
func stubGenerateSessionSummary(ctx context.Context, input GenerateSessionSummaryInput) (*SessionSummary, error) {
	return &SessionSummary{}, nil
}
func stubEmitSessionCompleted(ctx context.Context, input EmitSessionCompletedInput) error {
	return nil
}
func stubEmitWorkflowStepFailed(ctx context.Context, event WorkflowStepFailedEvent) error {
	return nil
}
func stubEmitQuestionGenerated(ctx context.Context, input EmitQuestionGeneratedInput) error {
	return nil
}
func stubEmitAnswerProcessed(ctx context.Context, input EmitAnswerProcessedInput) error {
	return nil
}
func stubEmitEvaluationCompleted(ctx context.Context, input EmitEvaluationCompletedInput) error {
	return nil
}
func stubRouteNextTurn(ctx context.Context, input RouteNextTurnInput) (*RouteNextTurnResult, error) {
	return &RouteNextTurnResult{
		Action:     "next",
		SpokenText: "Thank you. Let's continue.",
		Reason:     "stub",
	}, nil
}
func stubCheckOfflineReady(ctx context.Context, input CheckOfflineReadyInput) (*OfflineReadyStatus, error) {
	return &OfflineReadyStatus{Ready: true}, nil
}
func stubSyncPendingAnswers(ctx context.Context, input SyncPendingAnswersInput) ([]PendingAnswer, error) {
	return input.Pending, nil
}

// registerTestActivities registers all activity stubs in the test environment
// so that OnActivity mocking by string name works correctly.
func registerTestActivities(env *testsuite.TestWorkflowEnvironment) {
	env.RegisterActivityWithOptions(stubGenerateQuestion, activity.RegisterOptions{Name: GenerateQuestionActivityName})
	env.RegisterActivityWithOptions(stubEvaluateAnswer, activity.RegisterOptions{Name: EvaluateAnswerActivityName})
	env.RegisterActivityWithOptions(stubEvaluateSession, activity.RegisterOptions{Name: EvaluateSessionActivityName})
	env.RegisterActivityWithOptions(stubGenerateSessionSummary, activity.RegisterOptions{Name: GenerateSessionSummaryActivityName})
	env.RegisterActivityWithOptions(stubEmitSessionCompleted, activity.RegisterOptions{Name: EmitSessionCompletedActivityName})
	env.RegisterActivityWithOptions(stubEmitWorkflowStepFailed, activity.RegisterOptions{Name: EmitWorkflowStepFailedActivityName})
	env.RegisterActivityWithOptions(stubEmitQuestionGenerated, activity.RegisterOptions{Name: EmitQuestionGeneratedActivityName})
	env.RegisterActivityWithOptions(stubEmitAnswerProcessed, activity.RegisterOptions{Name: EmitAnswerProcessedActivityName})
	env.RegisterActivityWithOptions(stubEmitEvaluationCompleted, activity.RegisterOptions{Name: EmitEvaluationCompletedActivityName})
	env.RegisterActivityWithOptions(stubRouteNextTurn, activity.RegisterOptions{Name: RouteNextTurnActivityName})
	env.RegisterActivityWithOptions(stubCheckOfflineReady, activity.RegisterOptions{Name: CheckOfflineReadyActivityName})
	env.RegisterActivityWithOptions(stubSyncPendingAnswers, activity.RegisterOptions{Name: SyncPendingAnswersActivityName})
}

// signalCandidateGates sends joined + ready so the greeting phase can proceed in tests.
func signalCandidateGates(env *testsuite.TestWorkflowEnvironment) {
	env.RegisterDelayedCallback(func() {
		env.SignalWorkflow(CandidateEventSignalName, CandidateEventSignal{EventType: "joined"})
	}, time.Millisecond*10)
	env.RegisterDelayedCallback(func() {
		env.SignalWorkflow(CandidateEventSignalName, CandidateEventSignal{EventType: "ready"})
	}, time.Millisecond*50)
}

// TestInterviewWorkflow_HappyPath tests the complete workflow from greeting through summary.
func TestInterviewWorkflow_HappyPath(t *testing.T) {
	testSuite := &testsuite.WorkflowTestSuite{}
	env := testSuite.NewTestWorkflowEnvironment()
	registerTestActivities(env)

	// Mock GenerateQuestion activity (called twice: greeting + after first answer)
	env.OnActivity(GenerateQuestionActivityName, mock.Anything, mock.Anything).Return(
		&QuestionRecord{
			QuestionID:      "q-0",
			QuestionText:    "Tell me about your experience?",
			Topic:           "experience",
			DifficultyLevel: "medium",
		}, nil,
	)

	// Mock EvaluateAnswer activity
	env.OnActivity(EvaluateAnswerActivityName, mock.Anything, mock.Anything).Return(
		&EvaluationRecord{
			Score:                  8.5,
			Strengths:              []string{"clear communication"},
			Weaknesses:             []string{"could expand more"},
			ImprovementSuggestions: []string{"provide specific examples"},
		}, nil,
	)

	// Mock GenerateSessionSummary activity
	env.OnActivity(GenerateSessionSummaryActivityName, mock.Anything, mock.Anything).Return(
		&SessionSummary{
			OverallScore:        8.5,
			PerformanceRating:   "good",
			SummaryText:         "Strong candidate overall.",
			Strengths:           []string{"communication", "problem-solving"},
			AreasForImprovement: []string{"depth of technical answers"},
			Recommendations:     []string{"focus on specifics"},
		}, nil,
	)

	// Mock EmitSessionCompleted activity (fire-and-forget)
	env.OnActivity(EmitSessionCompletedActivityName, mock.Anything, mock.Anything).Return(nil)
	env.OnActivity(EmitQuestionGeneratedActivityName, mock.Anything, mock.Anything).Return(nil)
	env.OnActivity(RouteNextTurnActivityName, mock.Anything, mock.Anything).Return(
		&RouteNextTurnResult{Action: "next", SpokenText: "Thanks, next question."}, nil,
	)

	signalCandidateGates(env)

	// Submit an answer signal after a short delay
	env.RegisterDelayedCallback(func() {
		env.SignalWorkflow(SubmitAnswerSignalName, SubmitAnswerSignal{
			QuestionID: "q-0",
			TurnID:     "session-123:T2",
			AnswerText: "I have 5 years of experience in backend development.",
		})
	}, time.Millisecond*100)

	// End the session after the answer
	env.RegisterDelayedCallback(func() {
		env.SignalWorkflow(CommandSignalName, CommandSignal{Command: "end"})
	}, time.Millisecond*200)

	// Execute workflow
	env.ExecuteWorkflow(InterviewWorkflow, WorkflowInput{
		SessionID:    "session-123",
		UserID:       "user-456",
		JDID:         "jd-789",
		CVID:         "cv-012",
		MaxQuestions: 5,
	})

	assert.True(t, env.IsWorkflowCompleted())
	assert.NoError(t, env.GetWorkflowError())

	var result WorkflowResult
	assert.NoError(t, env.GetWorkflowResult(&result))
	assert.Equal(t, "session-123", result.SessionID)
	assert.Equal(t, PhaseCompleted, result.FinalPhase)
	assert.NotNil(t, result.Summary)
	assert.Equal(t, float32(8.5), result.Summary.OverallScore)
	assert.Len(t, result.Questions, 2) // Q1 + next question after first answer (greeting not counted)
	assert.Len(t, result.Evaluations, 1)
}

// TestInterviewWorkflow_SessionTimeout tests that the workflow ends on session timeout.
func TestInterviewWorkflow_SessionTimeout(t *testing.T) {
	testSuite := &testsuite.WorkflowTestSuite{}
	env := testSuite.NewTestWorkflowEnvironment()
	registerTestActivities(env)

	// Mock GenerateQuestion activity (greeting + Q1)
	env.OnActivity(GenerateQuestionActivityName, mock.Anything, mock.Anything).Return(
		&QuestionRecord{
			QuestionID:      "q-0",
			QuestionText:    "What motivates you?",
			Topic:           "motivation",
			DifficultyLevel: "easy",
		}, nil,
	)
	env.OnActivity(EmitQuestionGeneratedActivityName, mock.Anything, mock.Anything).Return(nil)

	signalCandidateGates(env)

	// Mock GenerateSessionSummary activity (called after timeout)
	env.OnActivity(GenerateSessionSummaryActivityName, mock.Anything, mock.Anything).Return(
		&SessionSummary{
			OverallScore:        0,
			PerformanceRating:   "incomplete",
			SummaryText:         "Session timed out.",
			Strengths:           []string{},
			AreasForImprovement: []string{},
			Recommendations:     []string{},
		}, nil,
	)
	env.OnActivity(EmitSessionCompletedActivityName, mock.Anything, mock.Anything).Return(nil)

	// Execute workflow with a very short timeout
	env.ExecuteWorkflow(InterviewWorkflow, WorkflowInput{
		SessionID:      "session-timeout",
		UserID:         "user-456",
		JDID:           "jd-789",
		CVID:           "cv-012",
		SessionTimeout: 1 * time.Second,
		MaxQuestions:   5,
	})

	assert.True(t, env.IsWorkflowCompleted())
	assert.NoError(t, env.GetWorkflowError())

	var result WorkflowResult
	assert.NoError(t, env.GetWorkflowResult(&result))
	assert.Equal(t, PhaseCompleted, result.FinalPhase)
	assert.NotNil(t, result.Summary)
}

// TestInterviewWorkflow_ActivityFailure tests error state transition on activity failure.
func TestInterviewWorkflow_ActivityFailure(t *testing.T) {
	testSuite := &testsuite.WorkflowTestSuite{}
	env := testSuite.NewTestWorkflowEnvironment()
	registerTestActivities(env)

	// Mock GenerateQuestion to fail (simulates all retries exhausted)
	env.OnActivity(GenerateQuestionActivityName, mock.Anything, mock.Anything).Return(
		(*QuestionRecord)(nil), assert.AnError,
	)

	// Mock EmitWorkflowStepFailed activity
	env.OnActivity(EmitWorkflowStepFailedActivityName, mock.Anything, mock.Anything).Return(nil)

	signalCandidateGates(env)

	// Execute workflow
	env.ExecuteWorkflow(InterviewWorkflow, WorkflowInput{
		SessionID: "session-fail",
		UserID:    "user-456",
		JDID:      "jd-789",
		CVID:      "cv-012",
	})

	assert.True(t, env.IsWorkflowCompleted())
	err := env.GetWorkflowError()
	assert.Error(t, err)
	assert.Contains(t, err.Error(), "GenerateQuestion")
	assert.Contains(t, err.Error(), "InterviewStepFailed")
}

// TestInterviewWorkflow_NextQuestionFailureAfterAnswer tests error transition when
// generating the next question fails after an answer is routed.
func TestInterviewWorkflow_NextQuestionFailureAfterAnswer(t *testing.T) {
	testSuite := &testsuite.WorkflowTestSuite{}
	env := testSuite.NewTestWorkflowEnvironment()
	registerTestActivities(env)

	// Activities may run concurrently (question prefetch): count atomically.
	var callCount atomic.Int32
	env.OnActivity(GenerateQuestionActivityName, mock.Anything, mock.Anything).Return(
		func(ctx context.Context, input GenerateQuestionInput) (*QuestionRecord, error) {
			n := callCount.Add(1)
			// greeting + first real question succeed; next after answer fails
			if n <= 2 {
				return &QuestionRecord{
					QuestionID:      "q-0",
					QuestionText:    "Describe your skills.",
					Topic:           "skills",
					DifficultyLevel: "medium",
				}, nil
			}
			return nil, assert.AnError
		},
	)
	env.OnActivity(EmitQuestionGeneratedActivityName, mock.Anything, mock.Anything).Return(nil)
	env.OnActivity(RouteNextTurnActivityName, mock.Anything, mock.Anything).Return(
		&RouteNextTurnResult{Action: "next", SpokenText: "Thanks."}, nil,
	)
	env.OnActivity(EmitWorkflowStepFailedActivityName, mock.Anything, mock.Anything).Return(nil)

	signalCandidateGates(env)

	env.RegisterDelayedCallback(func() {
		env.SignalWorkflow(SubmitAnswerSignalName, SubmitAnswerSignal{
			QuestionID: "q-0",
			TurnID:     "session-next-fail:T2",
			AnswerText: "I am skilled in Go and Python.",
		})
	}, time.Millisecond*100)

	env.ExecuteWorkflow(InterviewWorkflow, WorkflowInput{
		SessionID: "session-next-fail",
		UserID:    "user-456",
		JDID:      "jd-789",
		CVID:      "cv-012",
	})

	assert.True(t, env.IsWorkflowCompleted())
	err := env.GetWorkflowError()
	assert.Error(t, err)
	assert.Contains(t, err.Error(), "GenerateQuestion")
	assert.Contains(t, err.Error(), "questioning")
}

// TestInterviewWorkflow_SkipCommand tests the skip command signal.
func TestInterviewWorkflow_SkipCommand(t *testing.T) {
	testSuite := &testsuite.WorkflowTestSuite{}
	env := testSuite.NewTestWorkflowEnvironment()
	registerTestActivities(env)

	var callCount atomic.Int32
	// Mock GenerateQuestion activity (called multiple times, possibly concurrently)
	env.OnActivity(GenerateQuestionActivityName, mock.Anything, mock.Anything).Return(
		func(ctx context.Context, input GenerateQuestionInput) (*QuestionRecord, error) {
			callCount.Add(1)
			return &QuestionRecord{
				QuestionID:      "q-" + string(rune('0'+input.QuestionIndex)),
				QuestionText:    "Question " + string(rune('0'+input.QuestionIndex)),
				Topic:           "general",
				DifficultyLevel: "medium",
			}, nil
		},
	)

	// Mock GenerateSessionSummary
	env.OnActivity(GenerateSessionSummaryActivityName, mock.Anything, mock.Anything).Return(
		&SessionSummary{
			OverallScore:      0,
			PerformanceRating: "incomplete",
			SummaryText:       "Skipped questions.",
		}, nil,
	)
	env.OnActivity(EmitQuestionGeneratedActivityName, mock.Anything, mock.Anything).Return(nil)
	env.OnActivity(EmitSessionCompletedActivityName, mock.Anything, mock.Anything).Return(nil)

	signalCandidateGates(env)

	// Send skip command, then end
	env.RegisterDelayedCallback(func() {
		env.SignalWorkflow(CommandSignalName, CommandSignal{Command: "skip"})
	}, time.Millisecond*100)

	env.RegisterDelayedCallback(func() {
		env.SignalWorkflow(CommandSignalName, CommandSignal{Command: "end"})
	}, time.Millisecond*200)

	env.ExecuteWorkflow(InterviewWorkflow, WorkflowInput{
		SessionID:    "session-skip",
		UserID:       "user-456",
		JDID:         "jd-789",
		CVID:         "cv-012",
		MaxQuestions: 5,
	})

	assert.True(t, env.IsWorkflowCompleted())
	assert.NoError(t, env.GetWorkflowError())

	var result WorkflowResult
	assert.NoError(t, env.GetWorkflowResult(&result))
	assert.Equal(t, PhaseCompleted, result.FinalPhase)
	// Q1 + skipped-to next question (greeting not counted)
	assert.Len(t, result.Questions, 2)
}

// TestInterviewWorkflow_MaxQuestionsReached tests the workflow completes after max questions.
// R-22 `next` on the last question and R-33 reaching the question cap both
// lead to the closing turn.
func TestInterviewWorkflow_MaxQuestionsReached(t *testing.T) {
	testSuite := &testsuite.WorkflowTestSuite{}
	env := testSuite.NewTestWorkflowEnvironment()
	registerTestActivities(env)

	// Mock GenerateQuestion activity
	env.OnActivity(GenerateQuestionActivityName, mock.Anything, mock.Anything).Return(
		func(ctx context.Context, input GenerateQuestionInput) (*QuestionRecord, error) {
			return &QuestionRecord{
				QuestionID:      "q-" + string(rune('0'+input.QuestionIndex)),
				QuestionText:    "Question " + string(rune('0'+input.QuestionIndex)),
				Topic:           "general",
				DifficultyLevel: "medium",
			}, nil
		},
	)

	// Mock EvaluateAnswer activity
	env.OnActivity(EvaluateAnswerActivityName, mock.Anything, mock.Anything).Return(
		&EvaluationRecord{
			Score:                  7.0,
			Strengths:              []string{"good"},
			Weaknesses:             []string{"could improve"},
			ImprovementSuggestions: []string{"practice"},
		}, nil,
	)

	// Mock GenerateSessionSummary
	env.OnActivity(GenerateSessionSummaryActivityName, mock.Anything, mock.Anything).Return(
		&SessionSummary{
			OverallScore:      7.0,
			PerformanceRating: "good",
			SummaryText:       "Completed all questions.",
		}, nil,
	)
	emittedQuestions := make([]EmitQuestionGeneratedInput, 0, 4)
	env.OnActivity(EmitQuestionGeneratedActivityName, mock.Anything, mock.Anything).Return(
		func(ctx context.Context, input EmitQuestionGeneratedInput) error {
			emittedQuestions = append(emittedQuestions, input)
			return nil
		},
	)
	env.OnActivity(EmitSessionCompletedActivityName, mock.Anything, mock.Anything).Return(nil)
	env.OnActivity(RouteNextTurnActivityName, mock.Anything, mock.Anything).Return(
		&RouteNextTurnResult{Action: "next", SpokenText: "Thanks."}, nil,
	)
	receipts := make([]EmitAnswerProcessedInput, 0, 2)
	env.OnActivity(EmitAnswerProcessedActivityName, mock.Anything, mock.Anything).Return(
		func(ctx context.Context, input EmitAnswerProcessedInput) error {
			receipts = append(receipts, input)
			return nil
		},
	)

	signalCandidateGates(env)

	// Set MaxQuestions to 2, send 2 answers
	env.RegisterDelayedCallback(func() {
		env.SignalWorkflow(SubmitAnswerSignalName, SubmitAnswerSignal{
			// q-0 is the greeting; the first main question is q-1.
			QuestionID:   "q-1",
			TurnID:       "session-max:T2",
			SubmissionID: "submission-q-1",
			AnswerText:   "Answer 1",
		})
	}, time.Millisecond*100)

	env.RegisterDelayedCallback(func() {
		env.SignalWorkflow(SubmitAnswerSignalName, SubmitAnswerSignal{
			QuestionID:   "q-2",
			TurnID:       "session-max:T3",
			SubmissionID: "submission-q-2",
			AnswerText:   "Answer 2",
		})
	}, time.Millisecond*200)

	env.ExecuteWorkflow(InterviewWorkflow, WorkflowInput{
		SessionID:    "session-max",
		UserID:       "user-456",
		JDID:         "jd-789",
		CVID:         "cv-012",
		MaxQuestions: 2,
	})

	assert.True(t, env.IsWorkflowCompleted())
	assert.NoError(t, env.GetWorkflowError())

	var result WorkflowResult
	assert.NoError(t, env.GetWorkflowResult(&result))
	assert.Equal(t, PhaseCompleted, result.FinalPhase)
	assert.Len(t, result.Evaluations, 2)
	assert.Len(t, receipts, 2)
	assert.Equal(t, "accepted", receipts[0].Status)
	assert.Equal(t, "submission-q-1", receipts[0].SubmissionID)
	// R-22 / R-33: the last answer ends in the closing turn, and it is the last
	// question the candidate hears.
	if assert.NotEmpty(t, emittedQuestions) {
		last := emittedQuestions[len(emittedQuestions)-1]
		assert.Equal(t, "closing", last.Topic)
		assert.True(t, strings.HasSuffix(last.QuestionID, "-closing"), last.QuestionID)
	}
}

// TestInterviewWorkflow_WaitAfterEncourageDoesNotEmit keeps the mic open on
// the second silence: applyRouteCaps must preserve wait and the workflow must
// not publish another question_generated event.
func TestInterviewWorkflow_WaitAfterEncourageDoesNotEmit(t *testing.T) {
	testSuite := &testsuite.WorkflowTestSuite{}
	env := testSuite.NewTestWorkflowEnvironment()
	registerTestActivities(env)

	env.OnActivity(GenerateQuestionActivityName, mock.Anything, mock.Anything).Return(
		&QuestionRecord{
			QuestionID:      "hr-q-1",
			QuestionText:    "Tell me about OOP.",
			Topic:           "oop",
			DifficultyLevel: "medium",
			QuestionIndex:   1,
		}, nil,
	)
	env.OnActivity(GenerateSessionSummaryActivityName, mock.Anything, mock.Anything).Return(
		&SessionSummary{OverallScore: 0, PerformanceRating: "incomplete", SummaryText: "ended"}, nil,
	)
	env.OnActivity(EmitSessionCompletedActivityName, mock.Anything, mock.Anything).Return(nil)

	emitCount := 0
	env.OnActivity(EmitQuestionGeneratedActivityName, mock.Anything, mock.Anything).Return(
		func(ctx context.Context, input EmitQuestionGeneratedInput) error {
			emitCount++
			return nil
		},
	)
	env.OnActivity(RouteNextTurnActivityName, mock.Anything, mock.Anything).Return(
		func(ctx context.Context, input RouteNextTurnInput) (*RouteNextTurnResult, error) {
			if strings.TrimSpace(input.AnswerText) == "" && input.EncourageCount >= 1 {
				return &RouteNextTurnResult{Action: "wait", SpokenText: "", Reason: "silent_wait_after_encourage"}, nil
			}
			if strings.TrimSpace(input.AnswerText) == "" {
				return &RouteNextTurnResult{Action: "encourage", SpokenText: "Take your time.", Reason: "silence"}, nil
			}
			return &RouteNextTurnResult{Action: "next", SpokenText: "Thanks."}, nil
		},
	)

	signalCandidateGates(env)

	env.RegisterDelayedCallback(func() {
		env.SignalWorkflow(SubmitAnswerSignalName, SubmitAnswerSignal{
			QuestionID: "hr-q-1",
			TurnID:     "session-wait:T2",
			AnswerText: "",
		})
	}, time.Millisecond*100)

	var afterEncourage int
	env.RegisterDelayedCallback(func() {
		afterEncourage = emitCount
		env.SignalWorkflow(SubmitAnswerSignalName, SubmitAnswerSignal{
			QuestionID: "hr-q-1",
			TurnID:     "session-wait:T3",
			AnswerText: "",
		})
	}, time.Millisecond*200)

	var afterWait int
	env.RegisterDelayedCallback(func() {
		afterWait = emitCount
		env.SignalWorkflow(CommandSignalName, CommandSignal{Command: "end"})
	}, time.Millisecond*300)

	env.ExecuteWorkflow(InterviewWorkflow, WorkflowInput{
		SessionID:    "session-wait",
		UserID:       "user-456",
		JDID:         "jd-789",
		CVID:         "cv-012",
		MaxQuestions: 5,
	})

	assert.True(t, env.IsWorkflowCompleted())
	assert.NoError(t, env.GetWorkflowError())
	assert.GreaterOrEqual(t, afterEncourage, 3, "greeting + Q1 + encourage")
	assert.Equal(t, afterEncourage, afterWait, "wait must not emit question_generated")
}

// TestDefaultRetryPolicy verifies the retry policy configuration.
func TestDefaultRetryPolicy(t *testing.T) {
	policy := defaultRetryPolicy()
	assert.Equal(t, 1*time.Second, policy.InitialInterval)
	assert.Equal(t, 2.0, policy.BackoffCoefficient)
	assert.Equal(t, 30*time.Second, policy.MaximumInterval)
	assert.Equal(t, int32(3), policy.MaximumAttempts)
}

// TestInterviewPhaseConstants verifies phase string values.
func TestInterviewPhaseConstants(t *testing.T) {
	assert.Equal(t, InterviewPhase("greeting"), PhaseGreeting)
	assert.Equal(t, InterviewPhase("questioning"), PhaseQuestioning)
	assert.Equal(t, InterviewPhase("evaluation"), PhaseEvaluation)
	assert.Equal(t, InterviewPhase("summary"), PhaseSummary)
	assert.Equal(t, InterviewPhase("error"), PhaseError)
	assert.Equal(t, InterviewPhase("completed"), PhaseCompleted)
}

// TestInterviewWorkflow_ForfeitedCommand verifies that when a proctoring forfeiture occurs,
// the workflow handles the "forfeited" command signal and terminates cleanly.
func TestInterviewWorkflow_ForfeitedCommand(t *testing.T) {
	testSuite := &testsuite.WorkflowTestSuite{}
	env := testSuite.NewTestWorkflowEnvironment()
	registerTestActivities(env)

	env.OnActivity(GenerateQuestionActivityName, mock.Anything, mock.Anything).Return(
		&QuestionRecord{
			QuestionID:      "q-1",
			QuestionText:    "First Question",
			Topic:           "general",
			DifficultyLevel: "medium",
		}, nil,
	)
	env.OnActivity(EmitQuestionGeneratedActivityName, mock.Anything, mock.Anything).Return(nil)

	signalCandidateGates(env)

	// Signal workflow that session is forfeited during questioning
	env.RegisterDelayedCallback(func() {
		env.SignalWorkflow(CommandSignalName, CommandSignal{Command: "forfeited"})
	}, time.Millisecond*100)

	env.ExecuteWorkflow(InterviewWorkflow, WorkflowInput{
		SessionID:    "session-forfeited-test",
		UserID:       "user-1",
		JDID:         "jd-1",
		CVID:         "cv-1",
		MaxQuestions: 3,
	})

	assert.True(t, env.IsWorkflowCompleted())
	assert.NoError(t, env.GetWorkflowError())

	var result WorkflowResult
	assert.NoError(t, env.GetWorkflowResult(&result))
	assert.Equal(t, PhaseCompleted, result.FinalPhase)
	assert.Equal(t, "session-forfeited-test", result.SessionID)
}

// TestInterviewWorkflow_AwaitOfflineSTT_TimeoutFallsBack verifies that when offline STT
// or rich media never becomes ready, the workflow does not deadlock in an infinite loop.
// Instead, it times out gracefully and proceeds with evaluation using the best available text.
func TestInterviewWorkflow_AwaitOfflineSTT_TimeoutFallsBack(t *testing.T) {
	testSuite := &testsuite.WorkflowTestSuite{}
	env := testSuite.NewTestWorkflowEnvironment()
	registerTestActivities(env)

	env.OnActivity(GenerateQuestionActivityName, mock.Anything, mock.Anything).Return(
		&QuestionRecord{
			QuestionID:      "q-stt-timeout",
			QuestionText:    "What are Goroutines?",
			Topic:           "go",
			DifficultyLevel: "medium",
		}, nil,
	)
	env.OnActivity(EvaluateAnswerActivityName, mock.Anything, mock.Anything).Return(
		&EvaluationRecord{
			Score:                  9.0,
			Strengths:              []string{"accurate"},
			Weaknesses:             []string{},
			ImprovementSuggestions: []string{},
		}, nil,
	)
	env.OnActivity(GenerateSessionSummaryActivityName, mock.Anything, mock.Anything).Return(
		&SessionSummary{
			OverallScore:      9.0,
			PerformanceRating: "excellent",
			SummaryText:       "Great understanding of concurrency.",
		}, nil,
	)
	env.OnActivity(EmitSessionCompletedActivityName, mock.Anything, mock.Anything).Return(nil)
	env.OnActivity(EmitQuestionGeneratedActivityName, mock.Anything, mock.Anything).Return(nil)
	env.OnActivity(RouteNextTurnActivityName, mock.Anything, mock.Anything).Return(
		&RouteNextTurnResult{Action: "next", SpokenText: "Thanks."}, nil,
	)

	// Simulate offline STT never becoming ready (Ready: false)
	env.OnActivity(CheckOfflineReadyActivityName, mock.Anything, mock.Anything).Return(
		&OfflineReadyStatus{
			Ready:          false,
			WithAudio:      1,
			Decided:        0,
			RichMediaReady: false,
		}, nil,
	)

	signalCandidateGates(env)

	// Candidate submits answer
	env.RegisterDelayedCallback(func() {
		env.SignalWorkflow(SubmitAnswerSignalName, SubmitAnswerSignal{
			QuestionID: "q-stt-timeout",
			TurnID:     "session-stt-timeout:T2",
			AnswerText: "Goroutines are lightweight threads managed by the Go runtime.",
		})
	}, time.Millisecond*100)

	// Candidate ends session
	env.RegisterDelayedCallback(func() {
		env.SignalWorkflow(CommandSignalName, CommandSignal{Command: "end"})
	}, time.Millisecond*200)

	env.ExecuteWorkflow(InterviewWorkflow, WorkflowInput{
		SessionID:    "session-stt-timeout",
		UserID:       "user-stt",
		JDID:         "jd-stt",
		CVID:         "cv-stt",
		MaxQuestions: 1,
	})

	assert.True(t, env.IsWorkflowCompleted(), "Workflow should complete even if offline STT never finishes")
	assert.NoError(t, env.GetWorkflowError())

	var result WorkflowResult
	assert.NoError(t, env.GetWorkflowResult(&result))
	assert.Equal(t, PhaseCompleted, result.FinalPhase)
	assert.Equal(t, "session-stt-timeout", result.SessionID)
	assert.Len(t, result.Evaluations, 1)
}
