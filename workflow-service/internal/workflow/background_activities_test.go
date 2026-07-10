package workflow

import (
	"testing"

	"go.temporal.io/sdk/testsuite"
)

func TestEmailNotificationWorkflow(t *testing.T) {
	testSuite := &testsuite.WorkflowTestSuite{}
	env := testSuite.NewTestWorkflowEnvironment()

	// Register activities
	activities := NewBackgroundActivities()
	env.RegisterActivity(activities.SendEmail)

	payload := EmailNotificationPayload{
		To:      "user@example.com",
		Subject: "Interview Reminder",
		Body:    "Your interview is scheduled for tomorrow at 10am.",
	}

	env.ExecuteWorkflow(EmailNotificationWorkflow, payload)

	if !env.IsWorkflowCompleted() {
		t.Fatal("workflow did not complete")
	}

	if err := env.GetWorkflowError(); err != nil {
		t.Fatalf("workflow failed: %v", err)
	}
}

func TestEmailNotificationWorkflow_MissingTo(t *testing.T) {
	testSuite := &testsuite.WorkflowTestSuite{}
	env := testSuite.NewTestWorkflowEnvironment()

	activities := NewBackgroundActivities()
	env.RegisterActivity(activities.SendEmail)

	payload := EmailNotificationPayload{
		To:      "",
		Subject: "Test",
		Body:    "Test body",
	}

	env.ExecuteWorkflow(EmailNotificationWorkflow, payload)

	if !env.IsWorkflowCompleted() {
		t.Fatal("workflow did not complete")
	}

	err := env.GetWorkflowError()
	if err == nil {
		t.Fatal("expected workflow to fail with missing 'to' field")
	}
}

func TestAuditLogWorkflow(t *testing.T) {
	testSuite := &testsuite.WorkflowTestSuite{}
	env := testSuite.NewTestWorkflowEnvironment()

	activities := NewBackgroundActivities()
	env.RegisterActivity(activities.WriteAuditLog)

	payload := AuditLogPayload{
		Action:     "session.created",
		UserID:     "user-123",
		Resource:   "interview_session",
		ResourceID: "session-456",
	}

	env.ExecuteWorkflow(AuditLogWorkflow, payload)

	if !env.IsWorkflowCompleted() {
		t.Fatal("workflow did not complete")
	}

	if err := env.GetWorkflowError(); err != nil {
		t.Fatalf("workflow failed: %v", err)
	}
}

func TestAuditLogWorkflow_MissingAction(t *testing.T) {
	testSuite := &testsuite.WorkflowTestSuite{}
	env := testSuite.NewTestWorkflowEnvironment()

	activities := NewBackgroundActivities()
	env.RegisterActivity(activities.WriteAuditLog)

	payload := AuditLogPayload{
		Action:   "",
		UserID:   "user-123",
		Resource: "interview_session",
	}

	env.ExecuteWorkflow(AuditLogWorkflow, payload)

	if !env.IsWorkflowCompleted() {
		t.Fatal("workflow did not complete")
	}

	err := env.GetWorkflowError()
	if err == nil {
		t.Fatal("expected workflow to fail with missing 'action' field")
	}
}

func TestEmailNotificationPayloadWithMetadata(t *testing.T) {
	testSuite := &testsuite.WorkflowTestSuite{}
	env := testSuite.NewTestWorkflowEnvironment()

	activities := NewBackgroundActivities()
	env.RegisterActivity(activities.SendEmail)

	payload := EmailNotificationPayload{
		To:         "candidate@example.com",
		Subject:    "Welcome to AI Interview Platform",
		Body:       "Your account has been created.",
		TemplateID: "welcome-email",
		Metadata: map[string]interface{}{
			"userId":   "user-789",
			"platform": "web",
		},
	}

	env.ExecuteWorkflow(EmailNotificationWorkflow, payload)

	if !env.IsWorkflowCompleted() {
		t.Fatal("workflow did not complete")
	}

	if err := env.GetWorkflowError(); err != nil {
		t.Fatalf("workflow failed: %v", err)
	}
}

func TestAuditLogPayloadWithDetails(t *testing.T) {
	testSuite := &testsuite.WorkflowTestSuite{}
	env := testSuite.NewTestWorkflowEnvironment()

	activities := NewBackgroundActivities()
	env.RegisterActivity(activities.WriteAuditLog)

	payload := AuditLogPayload{
		Action:     "user.login",
		UserID:     "user-321",
		Resource:   "auth",
		ResourceID: "session-abc",
		Details: map[string]interface{}{
			"ip":        "192.168.1.1",
			"userAgent": "Mozilla/5.0",
		},
		Timestamp: "2024-01-15T10:30:00Z",
	}

	env.ExecuteWorkflow(AuditLogWorkflow, payload)

	if !env.IsWorkflowCompleted() {
		t.Fatal("workflow did not complete")
	}

	if err := env.GetWorkflowError(); err != nil {
		t.Fatalf("workflow failed: %v", err)
	}
}
