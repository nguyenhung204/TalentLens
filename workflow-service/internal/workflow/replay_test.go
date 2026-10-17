package workflow

import (
	"path/filepath"
	"testing"

	"github.com/stretchr/testify/require"
	"go.temporal.io/sdk/worker"
)

// TestInterviewWorkflow_ReplayCompatibility replays real Temporal histories
// (captured by TestCaptureReplayHistories) against the current workflow code.
// A failure here means a change altered the command sequence of executions
// already in flight and needs a workflow.GetVersion guard.
//
// v1-* fixtures were recorded before the route-failure / greeting-command /
// drain / session.completed-retry changes, so they exercise the legacy
// (DefaultVersion) branches; later prefixes exercise the versioned branches.
func TestInterviewWorkflow_ReplayCompatibility(t *testing.T) {
	fixtures, err := filepath.Glob(filepath.Join(replayFixtureDir, "*.json"))
	require.NoError(t, err)
	require.NotEmpty(t, fixtures, "replay fixtures missing from %s", replayFixtureDir)

	for _, fixture := range fixtures {
		fixture := fixture
		t.Run(filepath.Base(fixture), func(t *testing.T) {
			replayer := worker.NewWorkflowReplayer()
			replayer.RegisterWorkflow(InterviewWorkflow)
			require.NoError(t, replayer.ReplayWorkflowHistoryFromJSONFile(nil, fixture))
		})
	}
}
