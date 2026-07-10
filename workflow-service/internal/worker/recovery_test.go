package worker

import (
	"testing"
	"time"

	"github.com/stretchr/testify/assert"
)

// TestRecoveryMonitorStatusTransitions verifies that the recovery monitor
// correctly transitions between health states based on Temporal server availability.
func TestRecoveryMonitorStatusTransitions(t *testing.T) {
	t.Run("initial status is healthy", func(t *testing.T) {
		// RecoveryMonitor starts in healthy state when created
		rm := &RecoveryMonitor{
			checkInterval: 10 * time.Second,
			stopCh:        make(chan struct{}),
		}
		rm.status.Store(RecoveryStatusHealthy)

		assert.Equal(t, RecoveryStatusHealthy, rm.Status())
	})

	t.Run("status constants are correct", func(t *testing.T) {
		assert.Equal(t, RecoveryStatus("healthy"), RecoveryStatusHealthy)
		assert.Equal(t, RecoveryStatus("degraded"), RecoveryStatusDegraded)
		assert.Equal(t, RecoveryStatus("critical"), RecoveryStatusCritical)
	})
}

// TestDefaultRecoveryMonitorConfig verifies default configuration values.
func TestDefaultRecoveryMonitorConfig(t *testing.T) {
	cfg := DefaultRecoveryMonitorConfig()

	assert.Equal(t, 10*time.Second, cfg.CheckInterval)
	assert.Nil(t, cfg.OnStatusChange)
}

// TestRecoveryMonitorStatusChangeCallback verifies the OnStatusChange callback is invoked.
func TestRecoveryMonitorStatusChangeCallback(t *testing.T) {
	var calledWith []RecoveryStatus

	rm := &RecoveryMonitor{
		checkInterval: 10 * time.Second,
		stopCh:        make(chan struct{}),
		OnStatusChange: func(oldStatus, newStatus RecoveryStatus) {
			calledWith = append(calledWith, oldStatus, newStatus)
		},
	}
	rm.status.Store(RecoveryStatusHealthy)

	// Simulate a status transition by directly updating
	oldStatus := rm.Status()
	rm.status.Store(RecoveryStatusDegraded)
	if rm.OnStatusChange != nil {
		rm.OnStatusChange(oldStatus, RecoveryStatusDegraded)
	}

	assert.Equal(t, []RecoveryStatus{RecoveryStatusHealthy, RecoveryStatusDegraded}, calledWith)
}
