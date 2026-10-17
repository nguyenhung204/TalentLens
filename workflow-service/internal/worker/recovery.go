// Package worker provides Temporal worker pool management for the Workflow Service.
//
// # Workflow Recovery and Checkpoint Semantics (Requirements 10.7, 10.8, 10.9)
//
// Temporal provides durable execution guarantees through its event-sourcing model:
//
// ## Checkpoint Persistence (Requirement 10.7)
//
// Every workflow activity completion is automatically recorded as an event in Temporal's
// event history. This serves as the checkpoint mechanism:
//   - When an activity completes, Temporal persists the result in the workflow's event history
//   - The event history contains the full state, step index, and context data
//   - No explicit checkpoint code is needed — Temporal handles this transparently
//   - Each completed activity/decision is a "checkpoint" that survives worker restarts
//
// ## Automatic Replay After Restart (Requirement 10.8)
//
// When a worker restarts, Temporal's workflow replay mechanism reconstructs state:
//   - The Temporal server retains the full event history for all running workflows
//   - On worker restart, workflow code is re-executed ("replayed") against the event history
//   - During replay, activities are NOT re-executed — their recorded results are returned
//   - This brings the workflow back to exactly where it left off before the restart
//   - Signal handlers, timers, and all workflow state are faithfully reconstructed
//
// ## Temporal Server Unavailability (Requirement 10.9)
//
// If the Temporal server becomes unavailable:
//   - Workers cannot poll for new tasks or record activity completions
//   - Running activities will fail when trying to complete/heartbeat
//   - The Temporal SDK will automatically retry connecting to the server
//   - The RecoveryMonitor (below) detects this condition and logs critical errors
//   - Health status is updated to NOT_SERVING so k8s can route traffic elsewhere
//
// ## Worker Reassignment (Requirement 10.12)
//
// When a worker instance becomes unavailable:
//   - The Temporal server detects the loss via failed heartbeats (default 60s timeout)
//   - Pending activities are reassigned to other healthy workers in the task queue
//   - The StickyScheduleToStartTimeout (5s) controls how quickly tasks move to other workers
//   - Workflow tasks (not activities) use sticky execution with a similar timeout
package worker

import (
	"context"
	"fmt"
	"log"
	"sync"
	"sync/atomic"
	"time"

	"go.temporal.io/sdk/client"
)

// RecoveryStatus represents the current recovery state of the worker pool.
type RecoveryStatus string

const (
	// RecoveryStatusHealthy indicates the worker pool is connected and operating normally.
	RecoveryStatusHealthy RecoveryStatus = "healthy"

	// RecoveryStatusDegraded indicates the Temporal server is temporarily unreachable
	// but recovery is expected.
	RecoveryStatusDegraded RecoveryStatus = "degraded"

	// RecoveryStatusCritical indicates the Temporal server is unavailable and workflows
	// cannot persist checkpoints. Manual intervention may be required.
	RecoveryStatusCritical RecoveryStatus = "critical"
)

// RecoveryMonitor continuously checks the health of the Temporal connection and
// reports status changes. It satisfies Requirement 10.9 by detecting Temporal server
// unavailability and logging critical errors.
type RecoveryMonitor struct {
	client        client.Client
	status        atomic.Value // stores RecoveryStatus
	checkInterval time.Duration
	stopCh        chan struct{}
	wg            sync.WaitGroup

	// OnStatusChange is called when the recovery status transitions.
	// Can be used to update gRPC health check serving status.
	OnStatusChange func(oldStatus, newStatus RecoveryStatus)
}

// RecoveryMonitorConfig configures the recovery monitor.
type RecoveryMonitorConfig struct {
	// CheckInterval is how often to check Temporal server health. Default: 10s.
	CheckInterval time.Duration

	// OnStatusChange is an optional callback invoked on status transitions.
	OnStatusChange func(oldStatus, newStatus RecoveryStatus)
}

// DefaultRecoveryMonitorConfig returns sensible defaults for the recovery monitor.
func DefaultRecoveryMonitorConfig() RecoveryMonitorConfig {
	return RecoveryMonitorConfig{
		CheckInterval: 10 * time.Second,
	}
}

// NewRecoveryMonitor creates a new RecoveryMonitor that watches the Temporal server
// connection health. It detects unavailability and logs critical errors per Requirement 10.9.
func NewRecoveryMonitor(c client.Client, cfg RecoveryMonitorConfig) *RecoveryMonitor {
	if cfg.CheckInterval == 0 {
		cfg.CheckInterval = 10 * time.Second
	}

	rm := &RecoveryMonitor{
		client:         c,
		checkInterval:  cfg.CheckInterval,
		stopCh:         make(chan struct{}),
		OnStatusChange: cfg.OnStatusChange,
	}
	rm.status.Store(RecoveryStatusHealthy)
	return rm
}

// Start begins the periodic health check loop in a background goroutine.
func (rm *RecoveryMonitor) Start() {
	rm.wg.Add(1)
	go rm.monitorLoop()
	log.Println("Recovery monitor started: checking Temporal server health every", rm.checkInterval)
}

// Stop halts the monitoring loop and waits for it to finish.
func (rm *RecoveryMonitor) Stop() {
	close(rm.stopCh)
	rm.wg.Wait()
	log.Println("Recovery monitor stopped")
}

// Status returns the current recovery status.
func (rm *RecoveryMonitor) Status() RecoveryStatus {
	return rm.status.Load().(RecoveryStatus)
}

// monitorLoop runs the periodic Temporal server health check.
// On detection of unavailability it logs a CRITICAL error (Requirement 10.9):
// "Checkpoint cannot be persisted — Temporal server unavailable. Workflows halted."
func (rm *RecoveryMonitor) monitorLoop() {
	defer rm.wg.Done()

	consecutiveFailures := 0
	const degradedThreshold = 1 // After 1 failed check → degraded
	const criticalThreshold = 3 // After 3 consecutive failures → critical

	ticker := time.NewTicker(rm.checkInterval)
	defer ticker.Stop()

	for {
		select {
		case <-rm.stopCh:
			return
		case <-ticker.C:
			err := rm.checkTemporalHealth()
			oldStatus := rm.Status()

			if err != nil {
				consecutiveFailures++
				var newStatus RecoveryStatus

				if consecutiveFailures >= criticalThreshold {
					newStatus = RecoveryStatusCritical
					// Requirement 10.9: Log critical error for manual intervention
					log.Printf("CRITICAL: Checkpoint cannot be persisted — Temporal server unavailable "+
						"(consecutive failures: %d). Workflows halted, manual intervention required. Error: %v",
						consecutiveFailures, err)
				} else if consecutiveFailures >= degradedThreshold {
					newStatus = RecoveryStatusDegraded
					log.Printf("WARNING: Temporal server health check failed (attempt %d/%d): %v",
						consecutiveFailures, criticalThreshold, err)
				} else {
					newStatus = oldStatus
				}

				if newStatus != oldStatus {
					rm.status.Store(newStatus)
					if rm.OnStatusChange != nil {
						rm.OnStatusChange(oldStatus, newStatus)
					}
				}
			} else {
				// Server is reachable
				if consecutiveFailures > 0 {
					log.Printf("INFO: Temporal server connectivity restored after %d failed checks", consecutiveFailures)
				}
				consecutiveFailures = 0
				newStatus := RecoveryStatusHealthy
				if newStatus != oldStatus {
					rm.status.Store(newStatus)
					if rm.OnStatusChange != nil {
						rm.OnStatusChange(oldStatus, newStatus)
					}
				}
			}
		}
	}
}

// checkTemporalHealth verifies the Temporal server is reachable by calling the
// SDK's CheckHealth method. This confirms that the server is operational and
// checkpoint persistence (event history writes) is possible.
func (rm *RecoveryMonitor) checkTemporalHealth() error {
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()

	// CheckHealth is a lightweight call provided by the Temporal SDK client
	// that verifies connectivity to the Temporal server without listing workflows.
	_, err := rm.client.CheckHealth(ctx, &client.CheckHealthRequest{})
	if err != nil {
		return fmt.Errorf("temporal health check failed: %w", err)
	}
	return nil
}

// ValidateReplayCapability verifies that the Temporal server can replay a workflow's
// event history. This is used to confirm that workflow state recovery is functional
// (Requirement 10.8). Returns nil if the workflow exists and has retrievable history.
func ValidateReplayCapability(ctx context.Context, c client.Client, workflowID, runID string) error {
	// Describe the workflow to verify it exists and history is accessible
	desc, err := c.DescribeWorkflowExecution(ctx, workflowID, runID)
	if err != nil {
		return fmt.Errorf("failed to describe workflow %s: %w", workflowID, err)
	}

	if desc == nil || desc.WorkflowExecutionInfo == nil {
		return fmt.Errorf("workflow %s not found or has no execution info", workflowID)
	}

	// Verify event history is available by requesting it
	iter := c.GetWorkflowHistory(ctx, workflowID, runID, false, 0)
	if !iter.HasNext() {
		return fmt.Errorf("workflow %s has empty event history — replay not possible", workflowID)
	}

	// Read at least one event to confirm history is accessible
	_, err = iter.Next()
	if err != nil {
		return fmt.Errorf("failed to read event history for workflow %s: %w", workflowID, err)
	}

	return nil
}
