package repository

import (
	"context"
	"errors"

	"github.com/lib/pq"
)

// InsertAuditLogSQL writes one audit row per AuditLogWorkflow run. The
// idempotency key (workflow ID + run ID) makes a retried attempt whose first
// INSERT committed - but whose completion was lost - a no-op instead of a
// duplicate row (unique index from migration 37).
const InsertAuditLogSQL = `
	INSERT INTO audit_logs (actor_user_id, action, entity_type, entity_id, payload, created_at, idempotency_key)
	VALUES ($1::uuid, $2, $3, $4::uuid, $5::jsonb, $6::timestamptz, $7)
	ON CONFLICT (idempotency_key) WHERE idempotency_key IS NOT NULL DO NOTHING
`

// AuditLogRow is one audit_logs insert. ResourceID empty means NULL.
type AuditLogRow struct {
	UserID         string
	Action         string
	Resource       string
	ResourceID     string
	DetailsJSON    string
	Timestamp      string
	IdempotencyKey string
}

// InsertAuditLog persists an audit row (idempotent on IdempotencyKey).
func (p *Postgres) InsertAuditLog(ctx context.Context, row AuditLogRow) error {
	db, err := p.db()
	if err != nil {
		return err
	}
	var resourceID interface{}
	if row.ResourceID != "" {
		resourceID = row.ResourceID
	}
	_, err = db.ExecContext(ctx, InsertAuditLogSQL,
		row.UserID, row.Action, row.Resource, resourceID, row.DetailsJSON, row.Timestamp, row.IdempotencyKey)
	return err
}

// IsPermanentError reports Postgres errors that a retry cannot fix:
// class 22 (data exception, e.g. invalid uuid) and 23 (integrity violation).
func IsPermanentError(err error) bool {
	var pqErr *pq.Error
	if !errors.As(err, &pqErr) {
		return false
	}
	class := pqErr.Code.Class()
	return class == "22" || class == "23"
}
