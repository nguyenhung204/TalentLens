package workflow

import (
	"context"
	"errors"
	"sync"
	"testing"
	"time"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/mock"
	"github.com/stretchr/testify/require"
	"go.temporal.io/sdk/temporal"
	"go.temporal.io/sdk/testsuite"
	"go.temporal.io/sdk/workflow"
)

// pathRecorder counts the activity calls the failure-path tests assert on.
type pathRecorder struct {
	mu               sync.Mutex
	questionTurns    []string
	receipts         []string
	routeCalls       int
	stepFailed       int
	sessionCompleted int
	sessionAttempts  int
}

func (p *pathRecorder) snapshot() pathRecorder {
	p.mu.Lock()
	defer p.mu.Unlock()
	return pathRecorder{
		questionTurns:    append([]string(nil), p.questionTurns...),
		receipts:         append([]string(nil), p.receipts...),
		routeCalls:       p.routeCalls,
		stepFailed:       p.stepFailed,
		sessionCompleted: p.sessionCompleted,
		sessionAttempts:  p.sessionAttempts,
	}
}

type pathOptions struct {
	routeErr error
	// sessionCompletedFailures makes the first N EmitSessionCompleted attempts fail.
	sessionCompletedFailures int
}

// newPathEnv wires every activity the interview workflow uses with a recorder.
func newPathEnv(t *testing.T, opts pathOptions) (*testsuite.TestWorkflowEnvironment, *pathRecorder) {
	t.Helper()
	env := (&testsuite.WorkflowTestSuite{}).NewTestWorkflowEnvironment()
	registerTestActivities(env)
	rec := &pathRecorder{}

	env.OnActivity(GenerateQuestionActivityName, mock.Anything, mock.Anything).Return(
		func(ctx context.Context, in GenerateQuestionInput) (*QuestionRecord, error) {
			if in.IsGreeting {
				return &QuestionRecord{QuestionID: "greeting", QuestionText: "Welcome!"}, nil
			}
			return &QuestionRecord{QuestionID: "q-" + string(rune('0'+in.QuestionIndex)), QuestionText: "Explain Go.", Topic: "go"}, nil
		})
	env.OnActivity(EmitQuestionGeneratedActivityName, mock.Anything, mock.Anything).Return(
		func(ctx context.Context, in EmitQuestionGeneratedInput) error {
			rec.mu.Lock()
			rec.questionTurns = append(rec.questionTurns, in.TurnID)
			rec.mu.Unlock()
			return nil
		})
	env.OnActivity(EmitAnswerProcessedActivityName, mock.Anything, mock.Anything).Return(
		func(ctx context.Context, in EmitAnswerProcessedInput) error {
			rec.mu.Lock()
			rec.receipts = append(rec.receipts, in.Status)
			rec.mu.Unlock()
			return nil
		})
	env.OnActivity(RouteNextTurnActivityName, mock.Anything, mock.Anything).Return(
		func(ctx context.Context, in RouteNextTurnInput) (*RouteNextTurnResult, error) {
			rec.mu.Lock()
			rec.routeCalls++
			rec.mu.Unlock()
			if opts.routeErr != nil {
				return nil, opts.routeErr
			}
			return &RouteNextTurnResult{Action: "next", SpokenText: "Thanks."}, nil
		})
	env.OnActivity(EmitWorkflowStepFailedActivityName, mock.Anything, mock.Anything).Return(
		func(ctx context.Context, ev WorkflowStepFailedEvent) error {
			rec.mu.Lock()
			rec.stepFailed++
			rec.mu.Unlock()
			return nil
		})
	env.OnActivity(EmitSessionCompletedActivityName, mock.Anything, mock.Anything).Return(
		func(ctx context.Context, in EmitSessionCompletedInput) error {
			rec.mu.Lock()
			defer rec.mu.Unlock()
			rec.sessionAttempts++
			if opts.sessionCompletedFailures < 0 || rec.sessionAttempts <= opts.sessionCompletedFailures {
				return errors.New("kafka unavailable")
			}
			rec.sessionCompleted++
			return nil
		})
	env.OnActivity(EvaluateAnswerActivityName, mock.Anything, mock.Anything).Return(&EvaluationRecord{Score: 6}, nil)
	env.OnActivity(GenerateSessionSummaryActivityName, mock.Anything, mock.Anything).Return(
		&SessionSummary{OverallScore: 6, PerformanceRating: "fair", SummaryText: "ok"}, nil)
	return env, rec
}

func answerFor(sessionID, turn string) SubmitAnswerSignal {
	return SubmitAnswerSignal{
		SubmissionID: "sub-" + turn,
		QuestionID:   "q-1",
		TurnID:       sessionID + ":" + turn,
		AnswerText:   "Goroutines are cheap threads.",
	}
}

func executeInterview(env *testsuite.TestWorkflowEnvironment, sessionID string) {
	env.ExecuteWorkflow(InterviewWorkflow, WorkflowInput{SessionID: sessionID, UserID: "u-1", MaxQuestions: 3})
}

// AI routing failure mid-session must end the run on the existing
// system-failure path: no "accepted" receipt, no bank question, no
// session.completed with a score - just workflow_step_failed and a failed run.
func TestInterviewWorkflow_RouteFailureEndsSessionAsSystemFailure(t *testing.T) {
	env, rec := newPathEnv(t, pathOptions{
		routeErr: temporal.NewNonRetryableApplicationError("ai service down", "AIUnavailable", nil),
	})
	signalCandidateGates(env)
	env.RegisterDelayedCallback(func() {
		env.SignalWorkflow(SubmitAnswerSignalName, answerFor("s-route", "T2"))
	}, 100*time.Millisecond)

	executeInterview(env, "s-route")

	require.True(t, env.IsWorkflowCompleted())
	err := env.GetWorkflowError()
	require.Error(t, err)
	assert.Contains(t, err.Error(), "InterviewStepFailed")
	assert.Contains(t, err.Error(), "RouteNextTurn")

	got := rec.snapshot()
	assert.Equal(t, []string{"failed"}, got.receipts, "a failed route is never also 'accepted'")
	assert.Equal(t, []string{"s-route:T1", "s-route:T2"}, got.questionTurns, "no question after the failed turn")
	assert.Equal(t, 1, got.stepFailed, "workflow_step_failed is emitted once")
	assert.Zero(t, got.sessionAttempts, "session.completed must not be emitted")
}

// end / forfeited during the greeting gates is handled immediately instead of
// after the ready timeout: Q1 is never delivered.
func TestInterviewWorkflow_CommandDuringGreetingIsHandledImmediately(t *testing.T) {
	for _, command := range []string{"forfeited", "end"} {
		t.Run(command, func(t *testing.T) {
			env, rec := newPathEnv(t, pathOptions{})
			env.RegisterDelayedCallback(func() {
				env.SignalWorkflow(CandidateEventSignalName, CandidateEventSignal{EventType: "joined"})
			}, 10*time.Millisecond)
			env.RegisterDelayedCallback(func() {
				env.SignalWorkflow(CommandSignalName, CommandSignal{Command: command})
			}, 30*time.Millisecond)
			// No "ready": the old code sat in the 5-minute ready wait.

			executeInterview(env, "s-greet-"+command)

			require.True(t, env.IsWorkflowCompleted())
			require.NoError(t, env.GetWorkflowError())
			var result WorkflowResult
			require.NoError(t, env.GetWorkflowResult(&result))
			assert.Equal(t, PhaseCompleted, result.FinalPhase)
			assert.Equal(t, []string{"s-greet-" + command + ":T1"}, rec.snapshot().questionTurns,
				"only the greeting is delivered; Q1 is not emitted after %s", command)
		})
	}
}

// drainHarnessWorkflow puts a run on Q1 (turn T2), lets an answer signal
// queue up, then handles "end" exactly as the questioning loop would. The
// test environment cannot deliver end + answer in one workflow task, which
// is what makes the real drain happen.
func drainHarnessWorkflow(ctx workflow.Context, input WorkflowInput) (*WorkflowState, error) {
	r := newInterviewRun(ctx, input)
	r.state.CurrentPhase = PhaseQuestioning
	r.state.Questions = []QuestionRecord{{QuestionID: "q-1", QuestionText: "Explain Go.", QuestionIndex: 1}}
	r.state.QuestionIndex = 1
	r.state.TurnSequence = 2
	r.state.ActiveTurnID = input.SessionID + ":T2"
	if err := workflow.Sleep(ctx, time.Minute); err != nil {
		return nil, err
	}
	r.handleCommand(CommandSignal{Command: commandEnd})
	r.cancelTimer()
	return r.state, nil
}

func runDrainHarness(t *testing.T, legacy bool) (*WorkflowState, pathRecorder) {
	t.Helper()
	env, rec := newPathEnv(t, pathOptions{})
	env.RegisterWorkflow(drainHarnessWorkflow)
	if legacy {
		env.OnGetVersion(drainRecordOnlyChange, workflow.DefaultVersion, 1).Return(workflow.DefaultVersion)
	}
	env.RegisterDelayedCallback(func() {
		env.SignalWorkflow(SubmitAnswerSignalName, answerFor("s-drain", "T2"))
	}, 10*time.Millisecond)

	env.ExecuteWorkflow(drainHarnessWorkflow, WorkflowInput{SessionID: "s-drain", UserID: "u-1", MaxQuestions: 3})

	require.True(t, env.IsWorkflowCompleted())
	require.NoError(t, env.GetWorkflowError())
	var state WorkflowState
	require.NoError(t, env.GetWorkflowResult(&state))
	return &state, rec.snapshot()
}

// Answers drained at end are recorded and acknowledged, but not routed: no
// new question is spoken into a session that is closing.
func TestInterviewWorkflow_EndDrainsAnswersWithoutNewQuestions(t *testing.T) {
	state, got := runDrainHarness(t, false)

	assert.Zero(t, got.routeCalls, "drained answers are not routed")
	assert.Empty(t, got.questionTurns, "no new question after end")
	assert.Equal(t, []string{"accepted"}, got.receipts, "drained answer is acknowledged")
	require.Len(t, state.PendingAnswers, 1, "drained answer is kept for scoring")
	assert.Equal(t, "q-1", state.PendingAnswers[0].QuestionID)
	require.NotEmpty(t, state.ConversationHistory)
	assert.Equal(t, "candidate", state.ConversationHistory[len(state.ConversationHistory)-1].Role)
}

// Executions recorded before drainRecordOnlyChange keep routing drained answers.
func TestInterviewWorkflow_EndDrainLegacyVersionStillRoutes(t *testing.T) {
	_, got := runDrainHarness(t, true)

	assert.Equal(t, 1, got.routeCalls)
	assert.Equal(t, []string{"s-drain:T3"}, got.questionTurns)
}

// session.completed retries through a broker outage longer than the old
// 3-attempt policy (eventId is deterministic, so a duplicate is harmless).
func TestInterviewWorkflow_SessionCompletedEmitRetriesThroughOutage(t *testing.T) {
	env, rec := newPathEnv(t, pathOptions{sessionCompletedFailures: 6})
	signalCandidateGates(env)
	env.RegisterDelayedCallback(func() {
		env.SignalWorkflow(SubmitAnswerSignalName, answerFor("s-emit", "T2"))
	}, 100*time.Millisecond)
	env.RegisterDelayedCallback(func() {
		env.SignalWorkflow(CommandSignalName, CommandSignal{Command: "end"})
	}, 200*time.Millisecond)

	executeInterview(env, "s-emit")

	require.True(t, env.IsWorkflowCompleted())
	require.NoError(t, env.GetWorkflowError())
	got := rec.snapshot()
	assert.Equal(t, 7, got.sessionAttempts)
	assert.Equal(t, 1, got.sessionCompleted)
}

// If session.completed can never be published the run fails loudly instead
// of completing "successfully" with no completion event anywhere.
func TestInterviewWorkflow_SessionCompletedEmitExhaustedFailsWorkflow(t *testing.T) {
	env, rec := newPathEnv(t, pathOptions{sessionCompletedFailures: -1})
	signalCandidateGates(env)
	env.RegisterDelayedCallback(func() {
		env.SignalWorkflow(SubmitAnswerSignalName, answerFor("s-emit-fail", "T2"))
	}, 100*time.Millisecond)
	env.RegisterDelayedCallback(func() {
		env.SignalWorkflow(CommandSignalName, CommandSignal{Command: "end"})
	}, 200*time.Millisecond)

	executeInterview(env, "s-emit-fail")

	require.True(t, env.IsWorkflowCompleted())
	err := env.GetWorkflowError()
	require.Error(t, err)
	assert.Contains(t, err.Error(), "EmitSessionCompleted")
	got := rec.snapshot()
	assert.Greater(t, got.sessionAttempts, 3, "retried beyond the old 3-attempt policy")
	assert.Equal(t, 1, got.stepFailed)
}
