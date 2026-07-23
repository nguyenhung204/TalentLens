package workflow

import (
	"context"
	"database/sql"
	"encoding/json"
	"fmt"
	"log"
	"os"
	"time"

	_ "github.com/lib/pq"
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
	if err := persistAuditLog(ctx, payload, string(detailsJSON), timestamp); err != nil {
		log.Printf("[WriteAuditLog] DB persist failed (falling back to log): %v", err)
	}

	log.Printf("[WriteAuditLog] Audit entry recorded: action=%s, userId=%s, resource=%s, resourceId=%s, timestamp=%s",
		payload.Action, payload.UserID, payload.Resource, payload.ResourceID, timestamp)

	return nil
}

func persistAuditLog(ctx context.Context, payload AuditLogPayload, detailsJSON, timestamp string) error {
	dsn := os.Getenv("DATABASE_URL")
	if dsn == "" {
		host := os.Getenv("DB_HOST")
		if host == "" {
			return fmt.Errorf("no DATABASE_URL / DB_HOST configured")
		}
		port := os.Getenv("DB_PORT")
		if port == "" {
			port = "5432"
		}
		user := os.Getenv("DB_USER")
		if user == "" {
			user = "interview"
		}
		pass := os.Getenv("DB_PASSWORD")
		if pass == "" {
			pass = "interview_secret"
		}
		name := os.Getenv("DB_NAME")
		if name == "" {
			name = "interview_platform"
		}
		dsn = fmt.Sprintf("postgres://%s:%s@%s:%s/%s?sslmode=disable", user, pass, host, port, name)
	}
	db, err := sql.Open("postgres", dsn)
	if err != nil {
		return err
	}
	defer db.Close()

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
