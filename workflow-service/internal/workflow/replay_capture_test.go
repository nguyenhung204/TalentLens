package workflow

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"testing"
	"time"

	"github.com/stretchr/testify/require"
	enumspb "go.temporal.io/api/enums/v1"
	historypb "go.temporal.io/api/history/v1"
	"go.temporal.io/api/serviceerror"
	"go.temporal.io/api/temporalproto"
	"go.temporal.io/sdk/activity"
	"go.temporal.io/sdk/client"
	"go.temporal.io/sdk/temporal"
	"go.temporal.io/sdk/testsuite"
	"go.temporal.io/sdk/worker"
)

// replayCaptureEnv enables the history capture below. It needs the Temporal
// CLI dev server (downloaded by testsuite.StartDevServer), so it never runs in
// a normal `go test ./...`; the committed fixtures are what CI replays.
//
//	WORKFLOW_REPLAY_CAPTURE=1 go test ./internal/workflow -run TestCaptureReplayHistories -count=1
//
// WORKFLOW_REPLAY_CAPTURE_PREFIX names the fixture generation (default "v1").
const (
	replayCaptureEnv       = "WORKFLOW_REPLAY_CAPTURE"
	replayCapturePrefixEnv = "WORKFLOW_REPLAY_CAPTURE_PREFIX"
	replayCaptureQueue     = "replay-capture"
	replayFixtureDir       = "testdata/replay"
	replayRouteFailSession = "replay-route-fail"
	replaySignalGap        = 1500 * time.Millisecond
)

type captureStep struct {
	signal string
	arg    interface{}
	// noWait sends the next signal immediately so both land in one workflow task.
	noWait bool
}

type captureScenario struct {
	name  string
	steps []captureStep
}

func joinedStep() captureStep {
	return captureStep{signal: CandidateEventSignalName, arg: CandidateEventSignal{EventType: "joined"}}
}

func readyStep() captureStep {
	return captureStep{signal: CandidateEventSignalName, arg: CandidateEventSignal{EventType: "ready"}}
}

func answerStep(sessionID, submissionID, turn string, noWait bool) captureStep {
	return captureStep{signal: SubmitAnswerSignalName, noWait: noWait, arg: SubmitAnswerSignal{
		SubmissionID: submissionID,
		QuestionID:   "q-1",
		TurnID:       sessionID + ":" + turn,
		AnswerText:   "Goroutines and channels make concurrency simple.",
	}}
}

func commandStep(command string) captureStep {
	return captureStep{signal: CommandSignalName, arg: CommandSignal{Command: command}}
}

func mediaReadyStep() captureStep {
	return captureStep{signal: MediaReadySignalName, arg: MediaReadySignal{Revision: 1}}
}

func captureScenarios() []captureScenario {
	return []captureScenario{
		{name: "happy", steps: []captureStep{
			joinedStep(), readyStep(),
			answerStep("replay-happy", "sub-1", "T2", false),
			commandStep("end"), mediaReadyStep(),
		}},
		{name: "route-fail", steps: []captureStep{
			joinedStep(), readyStep(),
			answerStep(replayRouteFailSession, "sub-1", "T2", false),
			commandStep("end"), mediaReadyStep(),
		}},
		{name: "end-in-greeting", steps: []captureStep{
			joinedStep(), commandStep("end"), readyStep(), mediaReadyStep(),
		}},
		{name: "forfeit-in-greeting", steps: []captureStep{
			joinedStep(), commandStep("forfeited"), readyStep(),
		}},
		{name: "drain-on-end", steps: []captureStep{
			joinedStep(), readyStep(),
			answerStep("replay-drain-on-end", "sub-1", "T2", true),
			commandStep("end"), mediaReadyStep(),
		}},
	}
}

// --- deterministic activity stubs for the capture worker ---

func captureGenerateQuestion(ctx context.Context, input GenerateQuestionInput) (*QuestionRecord, error) {
	if input.IsGreeting {
		return &QuestionRecord{QuestionID: "greeting", QuestionText: "Welcome!", Topic: "greeting"}, nil
	}
	return &QuestionRecord{
		QuestionID:   "q-" + string(rune('0'+input.QuestionIndex)),
		QuestionText: "Tell me about Go concurrency.",
		Topic:        "go",
	}, nil
}

func captureRouteNextTurn(ctx context.Context, input RouteNextTurnInput) (*RouteNextTurnResult, error) {
	if input.SessionID == replayRouteFailSession {
		return nil, temporal.NewNonRetryableApplicationError("ai service down", "AIUnavailable", nil)
	}
	return &RouteNextTurnResult{Action: "next", SpokenText: "Thanks, next question."}, nil
}

func captureEvaluateAnswer(ctx context.Context, input EvaluateAnswerInput) (*EvaluationRecord, error) {
	return &EvaluationRecord{Score: 7, Strengths: []string{"clear"}}, nil
}

func captureSessionSummary(ctx context.Context, input GenerateSessionSummaryInput) (*SessionSummary, error) {
	return &SessionSummary{OverallScore: 7, PerformanceRating: "good", SummaryText: "ok"}, nil
}

func registerCaptureActivities(w worker.Worker) {
	register := func(fn interface{}, name string) {
		w.RegisterActivityWithOptions(fn, activity.RegisterOptions{Name: name})
	}
	register(captureGenerateQuestion, GenerateQuestionActivityName)
	register(captureRouteNextTurn, RouteNextTurnActivityName)
	register(captureEvaluateAnswer, EvaluateAnswerActivityName)
	register(stubEvaluateSession, EvaluateSessionActivityName)
	register(captureSessionSummary, GenerateSessionSummaryActivityName)
	register(stubEmitSessionCompleted, EmitSessionCompletedActivityName)
	register(stubEmitWorkflowStepFailed, EmitWorkflowStepFailedActivityName)
	register(stubEmitQuestionGenerated, EmitQuestionGeneratedActivityName)
	register(stubEmitAnswerProcessed, EmitAnswerProcessedActivityName)
	register(stubEmitEvaluationCompleted, EmitEvaluationCompletedActivityName)
	register(stubCheckOfflineReady, CheckOfflineReadyActivityName)
	register(stubSyncPendingAnswers, SyncPendingAnswersActivityName)
}

// TestCaptureReplayHistories records real Temporal histories of InterviewWorkflow
// as JSON fixtures for TestInterviewWorkflow_ReplayCompatibility.
func TestCaptureReplayHistories(t *testing.T) {
	if os.Getenv(replayCaptureEnv) == "" {
		t.Skipf("set %s=1 to capture replay fixtures against a Temporal dev server", replayCaptureEnv)
	}
	prefix := os.Getenv(replayCapturePrefixEnv)
	if prefix == "" {
		prefix = "v1"
	}
	ctx := context.Background()
	server, err := testsuite.StartDevServer(ctx, testsuite.DevServerOptions{})
	require.NoError(t, err)
	defer func() { _ = server.Stop() }()
	c := server.Client()

	w := worker.New(c, replayCaptureQueue, worker.Options{})
	w.RegisterWorkflow(InterviewWorkflow)
	registerCaptureActivities(w)
	require.NoError(t, w.Start())
	defer w.Stop()

	require.NoError(t, os.MkdirAll(replayFixtureDir, 0o755))
	for _, sc := range captureScenarios() {
		sessionID := "replay-" + sc.name
		workflowID := "interview-" + sessionID
		run, err := c.ExecuteWorkflow(ctx, client.StartWorkflowOptions{
			ID: workflowID, TaskQueue: replayCaptureQueue,
		}, InterviewWorkflow, WorkflowInput{SessionID: sessionID, UserID: "user-replay", MaxQuestions: 2})
		require.NoError(t, err)

		skipGap := false
		for _, step := range sc.steps {
			if !skipGap {
				time.Sleep(replaySignalGap)
			}
			if err := c.SignalWorkflow(ctx, workflowID, "", step.signal, step.arg); err != nil {
				// The run may legitimately close early (failure, forfeit).
				var notFound *serviceerror.NotFound
				require.True(t, errors.As(err, &notFound), "signal %s: %v", step.signal, err)
			}
			skipGap = step.noWait
		}
		waitCtx, cancel := context.WithTimeout(ctx, 2*time.Minute)
		_ = run.Get(waitCtx, nil) // failed runs are valid fixtures too
		cancel()

		var events []*historypb.HistoryEvent
		iter := c.GetWorkflowHistory(ctx, workflowID, run.GetRunID(), false, enumspb.HISTORY_EVENT_FILTER_TYPE_ALL_EVENT)
		for iter.HasNext() {
			event, err := iter.Next()
			require.NoError(t, err)
			events = append(events, event)
		}
		data, err := temporalproto.CustomJSONMarshalOptions{Indent: "  "}.Marshal(&historypb.History{Events: events})
		require.NoError(t, err)
		path := filepath.Join(replayFixtureDir, prefix+"-"+sc.name+".json")
		require.NoError(t, os.WriteFile(path, data, 0o644))
		t.Logf("captured %s (%d events)", path, len(events))
	}
}
