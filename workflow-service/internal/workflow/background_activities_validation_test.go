package workflow

import (
	"errors"
	"github.com/ai-interview/workflow-service/internal/repository"
	"strings"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
	"go.temporal.io/sdk/temporal"
	"go.temporal.io/sdk/testsuite"
)

// requireNonRetryable asserts err is an ApplicationError Temporal will not retry.
func requireNonRetryable(t *testing.T, err error) {
	t.Helper()
	require.Error(t, err)
	var appErr *temporal.ApplicationError
	require.True(t, errors.As(err, &appErr), "want ApplicationError, got %T: %v", err, err)
	assert.True(t, appErr.NonRetryable(), "validation errors must not be retried: %v", err)
}

func TestSendEmail_MissingFieldsAreNonRetryable(t *testing.T) {
	for name, payload := range map[string]EmailNotificationPayload{
		"to":      {Subject: "s", Body: "b"},
		"subject": {To: "a@example.com", Body: "b"},
		"body":    {To: "a@example.com", Subject: "s"},
	} {
		t.Run(name, func(t *testing.T) {
			env := (&testsuite.WorkflowTestSuite{}).NewTestActivityEnvironment()
			env.RegisterActivity(NewBackgroundActivities().SendEmail)

			_, err := env.ExecuteActivity(NewBackgroundActivities().SendEmail, payload)

			requireNonRetryable(t, err)
		})
	}
}

func TestWriteAuditLog_MissingFieldsAreNonRetryable(t *testing.T) {
	for name, payload := range map[string]AuditLogPayload{
		"action":   {UserID: "u", Resource: "r"},
		"userId":   {Action: "a", Resource: "r"},
		"resource": {Action: "a", UserID: "u"},
	} {
		t.Run(name, func(t *testing.T) {
			env := (&testsuite.WorkflowTestSuite{}).NewTestActivityEnvironment()
			env.RegisterActivity(NewBackgroundActivities().WriteAuditLog)

			_, err := env.ExecuteActivity(NewBackgroundActivities().WriteAuditLog, payload)

			requireNonRetryable(t, err)
		})
	}
}

// A retried WriteAuditLog attempt (same workflow run) must not insert a
// second row: the key is stable per run and the INSERT ignores conflicts.
func TestAuditLogIdempotencyKey_StablePerRun(t *testing.T) {
	assert.Equal(t, "audit-log-1:run-a", auditLogIdempotencyKey("audit-log-1", "run-a"))
	assert.NotEqual(t, auditLogIdempotencyKey("audit-log-1", "run-a"), auditLogIdempotencyKey("audit-log-1", "run-b"))
	assert.Contains(t, repository.InsertAuditLogSQL, "idempotency_key")
	assert.Contains(t, strings.Join(strings.Fields(repository.InsertAuditLogSQL), " "),
		"ON CONFLICT (idempotency_key) WHERE idempotency_key IS NOT NULL DO NOTHING")
}
