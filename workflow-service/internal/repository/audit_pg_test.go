package repository

import (
	"context"
	"testing"
	"time"

	"github.com/google/uuid"
)

func auditRow(userID, key string) AuditLogRow {
	return AuditLogRow{
		UserID:         userID,
		Action:         "interview.completed",
		Resource:       "interview_session",
		ResourceID:     uuid.NewString(),
		DetailsJSON:    `{"score": 80}`,
		Timestamp:      time.Now().UTC().Format(time.RFC3339Nano),
		IdempotencyKey: key,
	}
}

func TestPGInsertAuditLog(t *testing.T) {
	p, db := openPG(t)
	ctx := context.Background()
	userID := seedUser(t, db)
	row := auditRow(userID, "wf-1:run-1")

	if err := p.InsertAuditLog(ctx, row); err != nil {
		t.Fatalf("first insert: %v", err)
	}
	if err := p.InsertAuditLog(ctx, row); err != nil {
		t.Fatalf("retry with same key: %v", err)
	}
	if n := scanOne[int](t, db, `SELECT COUNT(*)::int FROM audit_logs WHERE idempotency_key = $1`, row.IdempotencyKey); n != 1 {
		t.Fatalf("rows for key = %d, want 1 (idempotent)", n)
	}
	var actor, action, entityType, entityID, payload string
	err := db.QueryRowContext(ctx, `
		SELECT actor_user_id::text, action, entity_type, entity_id::text, payload::text
		FROM audit_logs WHERE idempotency_key = $1`, row.IdempotencyKey).
		Scan(&actor, &action, &entityType, &entityID, &payload)
	if err != nil {
		t.Fatalf("read: %v", err)
	}
	if actor != userID || action != row.Action || entityType != row.Resource || entityID != row.ResourceID || payload != `{"score": 80}` {
		t.Fatalf("stored row = %s %s %s %s %s", actor, action, entityType, entityID, payload)
	}
	// A different key is a different row.
	if err := p.InsertAuditLog(ctx, auditRow(userID, "wf-1:run-2")); err != nil {
		t.Fatalf("second key: %v", err)
	}
	if n := scanOne[int](t, db, `SELECT COUNT(*)::int FROM audit_logs`); n != 2 {
		t.Fatalf("total rows = %d, want 2", n)
	}
}

func TestPGInsertAuditLogEmptyResourceIDIsNull(t *testing.T) {
	p, db := openPG(t)
	ctx := context.Background()
	row := auditRow(seedUser(t, db), "wf-null:run-1")
	row.ResourceID = ""
	if err := p.InsertAuditLog(ctx, row); err != nil {
		t.Fatalf("insert: %v", err)
	}
	if n := scanOne[int](t, db, `SELECT COUNT(*)::int FROM audit_logs WHERE idempotency_key = $1 AND entity_id IS NULL`, row.IdempotencyKey); n != 1 {
		t.Fatalf("rows with NULL entity_id = %d, want 1", n)
	}
}

func TestPGInsertAuditLogInvalidUUIDIsPermanent(t *testing.T) {
	p, db := openPG(t)
	ctx := context.Background()
	row := auditRow("not-a-uuid", "wf-bad:run-1")
	err := p.InsertAuditLog(ctx, row)
	if err == nil {
		t.Fatal("expected an error for a non-uuid actor")
	}
	if !IsPermanentError(err) {
		t.Fatalf("IsPermanentError(%v) = false, want true (class 22)", err)
	}
	if n := scanOne[int](t, db, `SELECT COUNT(*)::int FROM audit_logs`); n != 0 {
		t.Fatalf("rows = %d, want 0", n)
	}
}
