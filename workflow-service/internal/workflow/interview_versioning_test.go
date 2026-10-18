package workflow

import (
	"context"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/mock"
	"go.temporal.io/sdk/testsuite"
	"go.temporal.io/sdk/workflow"
)

// versionedChanges lists every GetVersion change ID introduced for the async
// turn path, Q1 prefetch, late-answer receipts, parallel evaluation emits,
// greeting commands, record-only drain, route-failure stop, the
// session.completed retry budget and unanswered zero scores.
var versionedChanges = []string{
	asyncTurnSideEffectsChange,
	prefetchQ1Change,
	closeoutStaleReceiptsChange,
	parallelEvaluationEmitsChange,
	greetingCommandsChange,
	drainRecordOnlyChange,
	routeFailureTerminalChange,
	sessionCompletedRetryChange,
	unansweredZeroScoresChange,
}

// versioningRecorder captures the activity calls the versioning tests assert on.
type versioningRecorder struct {
	mu                sync.Mutex
	events            []string // ordered "receipt:<status>" / "question:<turnId>"
	evaluationEmits   int
	q1BeforeReady     bool
	readySent         atomic.Bool
	lateReceiptStatus string
}

func (r *versioningRecorder) add(event string) {
	r.mu.Lock()
	defer r.mu.Unlock()
	r.events = append(r.events, event)
}

// runVersioningScenario drives greeting -> Q1 -> one accepted answer -> end,
// then signals one more answer after questioning ended.
func runVersioningScenario(t *testing.T, legacy bool) *versioningRecorder {
	t.Helper()
	testSuite := &testsuite.WorkflowTestSuite{}
	env := testSuite.NewTestWorkflowEnvironment()
	registerTestActivities(env)
	rec := &versioningRecorder{}

	if legacy {
		// Simulate replaying a history recorded before these changes existed.
		for _, changeID := range versionedChanges {
			env.OnGetVersion(changeID, workflow.DefaultVersion, 1).Return(workflow.DefaultVersion)
		}
	}

	env.OnActivity(GenerateQuestionActivityName, mock.Anything, mock.Anything).Return(
		func(ctx context.Context, input GenerateQuestionInput) (*QuestionRecord, error) {
			if input.QuestionIndex == 1 && !rec.readySent.Load() {
				rec.mu.Lock()
				rec.q1BeforeReady = true
				rec.mu.Unlock()
			}
			return &QuestionRecord{QuestionID: "q-1", QuestionText: "Tell me about Go.", Topic: "go"}, nil
		},
	)
	env.OnActivity(EmitQuestionGeneratedActivityName, mock.Anything, mock.Anything).Return(
		func(ctx context.Context, input EmitQuestionGeneratedInput) error {
			rec.add("question:" + input.TurnID)
			return nil
		},
	)
	env.OnActivity(EmitAnswerProcessedActivityName, mock.Anything, mock.Anything).Return(
		func(ctx context.Context, input EmitAnswerProcessedInput) error {
			if input.SubmissionID == "sub-late" {
				rec.mu.Lock()
				rec.lateReceiptStatus = input.Status
				rec.mu.Unlock()
			}
			rec.add("receipt:" + input.Status)
			return nil
		},
	)
	env.OnActivity(EmitEvaluationCompletedActivityName, mock.Anything, mock.Anything).Return(
		func(ctx context.Context, input EmitEvaluationCompletedInput) error {
			rec.mu.Lock()
			rec.evaluationEmits++
			rec.mu.Unlock()
			return nil
		},
	)
	env.OnActivity(RouteNextTurnActivityName, mock.Anything, mock.Anything).Return(
		&RouteNextTurnResult{Action: "next", SpokenText: "Thanks, next question."}, nil,
	)
	env.OnActivity(EvaluateAnswerActivityName, mock.Anything, mock.Anything).Return(
		&EvaluationRecord{Score: 7}, nil,
	)

	env.RegisterDelayedCallback(func() {
		env.SignalWorkflow(CandidateEventSignalName, CandidateEventSignal{EventType: "joined"})
	}, 10*time.Millisecond)
	env.RegisterDelayedCallback(func() {
		rec.readySent.Store(true)
		env.SignalWorkflow(CandidateEventSignalName, CandidateEventSignal{EventType: "ready"})
	}, 50*time.Millisecond)
	env.RegisterDelayedCallback(func() {
		env.SignalWorkflow(SubmitAnswerSignalName, SubmitAnswerSignal{
			SubmissionID: "sub-1",
			QuestionID:   "q-1",
			TurnID:       "session-v:T2",
			AnswerText:   "Goroutines and channels.",
		})
	}, 100*time.Millisecond)
	env.RegisterDelayedCallback(func() {
		env.SignalWorkflow(CommandSignalName, CommandSignal{Command: "end"})
	}, 200*time.Millisecond)
	env.RegisterDelayedCallback(func() {
		env.SignalWorkflow(SubmitAnswerSignalName, SubmitAnswerSignal{
			SubmissionID: "sub-late",
			QuestionID:   "q-1",
			TurnID:       "session-v:T3",
			AnswerText:   "One more thing...",
		})
	}, 300*time.Millisecond)

	env.ExecuteWorkflow(InterviewWorkflow, WorkflowInput{
		SessionID:    "session-v",
		UserID:       "user-v",
		MaxQuestions: 5,
	})

	assert.True(t, env.IsWorkflowCompleted())
	assert.NoError(t, env.GetWorkflowError())
	var result WorkflowResult
	assert.NoError(t, env.GetWorkflowResult(&result))
	assert.Equal(t, PhaseCompleted, result.FinalPhase)
	assert.Len(t, result.Evaluations, 1)
	return rec
}

func indexOf(events []string, want string) int {
	for i, e := range events {
		if e == want {
			return i
		}
	}
	return -1
}

// Executions recorded before the versioned changes must keep the legacy
// command sequence: Q1 generated only after "ready", no late-answer receipt.
func TestInterviewWorkflow_LegacyVersionPath(t *testing.T) {
	rec := runVersioningScenario(t, true)

	assert.False(t, rec.q1BeforeReady, "legacy path must not prefetch Q1")
	assert.Equal(t, "", rec.lateReceiptStatus, "legacy path does not receipt late answers")
	assert.Equal(t, 1, rec.evaluationEmits)
	accepted := indexOf(rec.events, "receipt:accepted")
	nextQuestion := indexOf(rec.events, "question:session-v:T3")
	assert.True(t, accepted >= 0 && nextQuestion > accepted, "receipt precedes next question: %v", rec.events)
}

// New executions prefetch Q1, keep receipt -> next question ordering while
// the receipt runs concurrently, and acknowledge late answers as STALE_TURN.
func TestInterviewWorkflow_VersionedAsyncPath(t *testing.T) {
	rec := runVersioningScenario(t, false)

	assert.True(t, rec.q1BeforeReady, "Q1 should be generated in parallel with the greeting")
	assert.Equal(t, "STALE_TURN", rec.lateReceiptStatus, "late answer must get a terminal receipt")
	assert.Equal(t, 1, rec.evaluationEmits)
	accepted := indexOf(rec.events, "receipt:accepted")
	nextQuestion := indexOf(rec.events, "question:session-v:T3")
	assert.True(t, accepted >= 0 && nextQuestion > accepted, "receipt precedes next question: %v", rec.events)
}
