package workflow

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log"
	"time"

	"github.com/lib/pq"
	"go.temporal.io/sdk/activity"
	"go.temporal.io/sdk/temporal"
	"go.temporal.io/sdk/workflow"
)

// EmailNotificationPayload matches the payload structure sent by the NestJS Temporal Client.
type EmailNotificationPayload struct {
	To         string                 `json:"to"`
	Subject    string                 `json:"subject"`
	Body       string                 `json:"body"`
	TemplateID string                 `json:"templateId,omitempty"`
	Metadata   map[string]interface{} `json:"metadata,omitempty"`
}

// AuditLogPayload matches the payload structure sent by the NestJS Temporal Client.
type AuditLogPayload struct {
	Action     string                 `json:"action"`
	UserID     string                 `json:"userId"`
	Resource   string                 `json:"resource"`
	ResourceID string                 `json:"resourceId,omitempty"`
	Details    map[string]interface{} `json:"details,omitempty"`
	Timestamp  string                 `json:"timestamp,omitempty"`
}

// BackgroundActivities holds the activity implementations for consolidated
// background tasks (email notifications, audit logging). These are triggered
// by the NestJS Temporal Client on the "background-tasks" task queue.
type BackgroundActivities struct{}

// NewBackgroundActivities creates a new BackgroundActivities instance.
func NewBackgroundActivities() *BackgroundActivities {
	return &BackgroundActivities{}
}

// --- Workflow Definitions ---

// EmailNotificationWorkflow is a Temporal workflow that orchestrates sending an email notification.
// It is triggered by the NestJS Temporal Client via the "background-tasks" task queue.
func EmailNotificationWorkflow(ctx workflow.Context, payload EmailNotificationPayload) error {
	activityOpts := workflow.ActivityOptions{
		StartToCloseTimeout: 30 * time.Second,
		RetryPolicy: &temporal.RetryPolicy{
			InitialInterval:    1 * time.Second,
			BackoffCoefficient: 2.0,
			MaximumInterval:    30 * time.Second,
			MaximumAttempts:    3,
		},
	}
	ctx = workflow.WithActivityOptions(ctx, activityOpts)

	logger := workflow.GetLogger(ctx)
	logger.Info("EmailNotificationWorkflow started", "to", payload.To, "subject", payload.Subject)

	err := workflow.ExecuteActivity(ctx, "SendEmail", payload).Get(ctx, nil)
	if err != nil {
		logger.Error("EmailNotificationWorkflow failed", "error", err)
		return err
	}

	logger.Info("EmailNotificationWorkflow completed", "to", payload.To)
	return nil
}

// AuditLogWorkflow is a Temporal workflow that orchestrates writing an audit log entry.
// It is triggered by the NestJS Temporal Client via the "background-tasks" task queue.
func AuditLogWorkflow(ctx workflow.Context, payload AuditLogPayload) error {
	activityOpts := workflow.ActivityOptions{
		StartToCloseTimeout: 15 * time.Second,
		RetryPolicy: &temporal.RetryPolicy{
			InitialInterval:    500 * time.Millisecond,
			BackoffCoefficient: 2.0,
			MaximumInterval:    10 * time.Second,
			MaximumAttempts:    3,
		},
	}
	ctx = workflow.WithActivityOptions(ctx, activityOpts)

	logger := workflow.GetLogger(ctx)
	logger.Info("AuditLogWorkflow started", "action", payload.Action, "userId", payload.UserID, "resource", payload.Resource)

	err := workflow.ExecuteActivity(ctx, "WriteAuditLog", payload).Get(ctx, nil)
	if err != nil {
		logger.Error("AuditLogWorkflow failed", "error", err)
		return err
	}

	logger.Info("AuditLogWorkflow completed", "action", payload.Action, "userId", payload.UserID)
	return nil
}

// --- Activity Implementations ---

// SendEmail sends an email notification. This is a stub implementation;
// real email sending (SMTP, SES, etc.) will be configured later.
func (a *BackgroundActivities) SendEmail(ctx context.Context, payload EmailNotificationPayload) error {
	info := activity.GetInfo(ctx)
	log.Printf("[SendEmail] Activity attempt %d: to=%s, subject=%s, templateId=%s",
		info.Attempt, payload.To, payload.Subject, payload.TemplateID)

	// Validate required fields
	if payload.To == "" {
		return fmt.Errorf("email recipient (to) is required")
	}
	if payload.Subject == "" {
		return fmt.Errorf("email subject is required")
	}
	if payload.Body == "" {
		return fmt.Errorf("email body is required")
	}

	// Stub: In production, integrate with SMTP/SES/SendGrid here.
	// For now, log the email send and return success.
	log.Printf("[SendEmail] Email sent successfully: to=%s, subject=%s", payload.To, payload.Subject)

	return nil
}

// WriteAuditLog persists an audit log entry to Postgres audit_logs when DB is available.
func (a *BackgroundActivities) WriteAuditLog(ctx context.Context, payload AuditLogPayload) error {
	info := activity.GetInfo(ctx)
	log.Printf("[WriteAuditLog] Activity attempt %d: action=%s, userId=%s, resource=%s, resourceId=%s",
		info.Attempt, payload.Action, payload.UserID, payload.Resource, payload.ResourceID)

	if payload.Action == "" {
		return fmt.Errorf("audit log action is required")
	}
	if payload.UserID == "" {
		return fmt.Errorf("audit log userId is required")
	}
	if payload.Resource == "" {
		return fmt.Errorf("audit log resource is required")
	}

	timestamp := payload.Timestamp
	if timestamp == "" {
		timestamp = time.Now().UTC().Format(time.RFC3339)
	}

	detailsJSON, _ := json.Marshal(payload.Details)
	if !dbConfigured() {
		// Local/dev runs without Postgres keep the previous log-only behaviour.
		log.Printf("[WriteAuditLog] no DATABASE_URL / DB_HOST configured; audit entry is log-only")
	} else if err := persistAuditLog(ctx, payload, string(detailsJSON), timestamp); err != nil {
		// Surface the failure so Temporal retries instead of silently dropping
		// the audit row. Bad data (invalid uuid, constraint violation) cannot
		// succeed on retry and fails the workflow immediately.
		log.Printf("[WriteAuditLog] DB persist failed: %v", err)
		if isPermanentPGError(err) {
			return temporal.NewNonRetryableApplicationError(
				fmt.Sprintf("audit log rejected by database: %v", err), "AuditLogInvalid", err)
		}
		return fmt.Errorf("persist audit log: %w", err)
	}

	log.Printf("[WriteAuditLog] Audit entry recorded: action=%s, userId=%s, resource=%s, resourceId=%s, timestamp=%s",
		payload.Action, payload.UserID, payload.Resource, payload.ResourceID, timestamp)

	return nil
}

func persistAuditLog(ctx context.Context, payload AuditLogPayload, detailsJSON, timestamp string) error {
	// Reuse the process-wide pool: opening a pool per audit write paid a TCP +
	// auth handshake every call and could exhaust Postgres connections.
	db, err := getHydrateDB()
	if err != nil {
		return err
	}

	var resourceID interface{}
	if payload.ResourceID != "" {
		resourceID = payload.ResourceID
	}
	_, err = db.ExecContext(ctx, `
		INSERT INTO audit_logs (actor_user_id, action, entity_type, entity_id, payload, created_at)
		VALUES ($1::uuid, $2, $3, $4::uuid, $5::jsonb, $6::timestamptz)
	`, payload.UserID, payload.Action, payload.Resource, resourceID, detailsJSON, timestamp)
	return err
}

// isPermanentPGError reports Postgres errors that a retry cannot fix:
// class 22 (data exception, e.g. invalid uuid) and 23 (integrity violation).
func isPermanentPGError(err error) bool {
	var pqErr *pq.Error
	if !errors.As(err, &pqErr) {
		return false
	}
	class := pqErr.Code.Class()
	return class == "22" || class == "23"
}
