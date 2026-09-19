package workflow

import (
	"context"
	"fmt"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/mock"
	"go.temporal.io/sdk/testsuite"
)

// TestInterviewWorkflow_FinalQuestionExhaustion verifies that when an interview
// has 3 questions and candidate stays silent, exhausting retries on Q1 advances to Q2,
// on Q2 advances to Q3, and exhausting retries on Q3 terminates cleanly with PhaseCompleted.
func TestInterviewWorkflow_FinalQuestionExhaustion(t *testing.T) {
	testSuite := &testsuite.WorkflowTestSuite{}
	env := testSuite.NewTestWorkflowEnvironment()
	registerTestActivities(env)

	var questionGenCount int32
	env.OnActivity(GenerateQuestionActivityName, mock.Anything, mock.Anything).Return(
		func(ctx context.Context, input GenerateQuestionInput) (*QuestionRecord, error) {
			idx := atomic.AddInt32(&questionGenCount, 1)
			return &QuestionRecord{
				QuestionID:      fmt.Sprintf("q-%d", idx),
				QuestionText:    fmt.Sprintf("Main question %d", idx),
				Topic:           "engineering",
				DifficultyLevel: "medium",
				QuestionIndex:   int(idx),
			}, nil
		},
	)

	var mu sync.Mutex
	var lastTurnID, lastQuestionID string
	var emittedQuestions []string

	env.OnActivity(EmitQuestionGeneratedActivityName, mock.Anything, mock.Anything).Return(
		func(ctx context.Context, input EmitQuestionGeneratedInput) error {
			mu.Lock()
			lastTurnID = input.TurnID
			lastQuestionID = input.QuestionID
			emittedQuestions = append(emittedQuestions, input.QuestionID)
			mu.Unlock()
			return nil
		},
	)
	env.OnActivity(EmitAnswerProcessedActivityName, mock.Anything, mock.Anything).Return(nil)

	var silenceCount int32
	env.OnActivity(RouteNextTurnActivityName, mock.Anything, mock.Anything).Return(
		func(ctx context.Context, input RouteNextTurnInput) (*RouteNextTurnResult, error) {
			count := atomic.AddInt32(&silenceCount, 1)
			// For each question: 1st silence -> encourage, 2nd silence -> encourage, 3rd silence -> next
			rem := count % 3
			if rem == 1 || rem == 2 {
				return &RouteNextTurnResult{Action: "encourage", SpokenText: "Please take your time."}, nil
			}
			return &RouteNextTurnResult{Action: "next", SpokenText: "Moving on to next."}, nil
		},
	)

	env.OnActivity(GenerateSessionSummaryActivityName, mock.Anything, mock.Anything).Return(
		&SessionSummary{
			OverallScore:        5.0,
			PerformanceRating:   "needs_improvement",
			SummaryText:         "Candidate remained silent across all 3 questions.",
			Strengths:           []string{},
			AreasForImprovement: []string{"Participation"},
			Recommendations:     []string{},
		}, nil,
	)
	env.OnActivity(EmitSessionCompletedActivityName, mock.Anything, mock.Anything).Return(nil)

	signalCandidateGates(env)

	// Send 9 silent answers (3 per question) spaced out after candidate gates
	for i := 0; i < 9; i++ {
		env.RegisterDelayedCallback(func() {
			mu.Lock()
			tID := lastTurnID
			qID := lastQuestionID
			mu.Unlock()
			if tID != "" {
				env.SignalWorkflow(SubmitAnswerSignalName, SubmitAnswerSignal{
					TurnID:     tID,
					QuestionID: qID,
					AnswerText: "",
				})
			}
		}, time.Millisecond*time.Duration(100+100*i))
	}

	env.ExecuteWorkflow(InterviewWorkflow, WorkflowInput{
		SessionID:          "session-3q-exhaustion",
		UserID:             "user-1",
		JDID:               "jd-1",
		LanguagePreference: "en",
		MaxQuestions:       3,
	})

	assert.True(t, env.IsWorkflowCompleted())
	assert.NoError(t, env.GetWorkflowError())

	var result WorkflowResult
	assert.NoError(t, env.GetWorkflowResult(&result))
	assert.Equal(t, "session-3q-exhaustion", result.SessionID)
	assert.Equal(t, PhaseCompleted, result.FinalPhase)
	assert.NotNil(t, result.Summary)

	// Verify closing turn was emitted and questioning ended
	mu.Lock()
	defer mu.Unlock()
	assert.Contains(t, emittedQuestions[len(emittedQuestions)-1], "closing")
}

// TestInterviewWorkflow_FinalQuestionValidAnswer verifies that Q3 receiving a valid answer
// transitions normally to completion without getting stuck.
func TestInterviewWorkflow_FinalQuestionValidAnswer(t *testing.T) {
	testSuite := &testsuite.WorkflowTestSuite{}
	env := testSuite.NewTestWorkflowEnvironment()
	registerTestActivities(env)

	var questionGenCount int32
	env.OnActivity(GenerateQuestionActivityName, mock.Anything, mock.Anything).Return(
		func(ctx context.Context, input GenerateQuestionInput) (*QuestionRecord, error) {
			idx := atomic.AddInt32(&questionGenCount, 1)
			return &QuestionRecord{
				QuestionID:      fmt.Sprintf("q-%d", idx),
				QuestionText:    fmt.Sprintf("Main question %d", idx),
				Topic:           "engineering",
				DifficultyLevel: "medium",
				QuestionIndex:   int(idx),
			}, nil
		},
	)

	var mu sync.Mutex
	var lastTurnID, lastQuestionID string
	var emittedQuestions []string

	env.OnActivity(EmitQuestionGeneratedActivityName, mock.Anything, mock.Anything).Return(
		func(ctx context.Context, input EmitQuestionGeneratedInput) error {
			mu.Lock()
			lastTurnID = input.TurnID
			lastQuestionID = input.QuestionID
			emittedQuestions = append(emittedQuestions, input.QuestionID)
			mu.Unlock()
			return nil
		},
	)
	env.OnActivity(EmitAnswerProcessedActivityName, mock.Anything, mock.Anything).Return(nil)

	// RouteNextTurn advances to next question for each answer
	env.OnActivity(RouteNextTurnActivityName, mock.Anything, mock.Anything).Return(
		&RouteNextTurnResult{Action: "next", SpokenText: "Thank you for the answer."}, nil,
	)

	env.OnActivity(GenerateSessionSummaryActivityName, mock.Anything, mock.Anything).Return(
		&SessionSummary{
			OverallScore:        8.5,
			PerformanceRating:   "good",
			SummaryText:         "Candidate answered all questions well.",
			Strengths:           []string{"Communication"},
			AreasForImprovement: []string{},
			Recommendations:     []string{},
		}, nil,
	)
	env.OnActivity(EmitSessionCompletedActivityName, mock.Anything, mock.Anything).Return(nil)

	signalCandidateGates(env)

	// Send answers for Q1, Q2, and Q3
	for i := 0; i < 3; i++ {
		idx := i + 1
		env.RegisterDelayedCallback(func() {
			mu.Lock()
			tID := lastTurnID
			qID := lastQuestionID
			mu.Unlock()
			if tID != "" {
				env.SignalWorkflow(SubmitAnswerSignalName, SubmitAnswerSignal{
					TurnID:     tID,
					QuestionID: qID,
					AnswerText: fmt.Sprintf("Candidate answer for question %d with sufficient substance.", idx),
				})
			}
		}, time.Millisecond*time.Duration(100+100*i))
	}

	env.ExecuteWorkflow(InterviewWorkflow, WorkflowInput{
		SessionID:          "session-3q-normal",
		UserID:             "user-1",
		JDID:               "jd-1",
		LanguagePreference: "en",
		MaxQuestions:       3,
	})

	assert.True(t, env.IsWorkflowCompleted())
	assert.NoError(t, env.GetWorkflowError())

	var result WorkflowResult
	assert.NoError(t, env.GetWorkflowResult(&result))
	assert.Equal(t, "session-3q-normal", result.SessionID)
	assert.Equal(t, PhaseCompleted, result.FinalPhase)
	assert.NotNil(t, result.Summary)

	// Verify closing turn was emitted
	mu.Lock()
	defer mu.Unlock()
	assert.Contains(t, emittedQuestions[len(emittedQuestions)-1], "closing")
}
