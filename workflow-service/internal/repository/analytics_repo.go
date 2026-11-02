package repository

import (
	"context"
	"database/sql"
	"time"
)

// Analytics answers the GetAnalytics aggregate over interview_sessions.
type Analytics struct {
	db *sql.DB
}

// NewAnalytics wraps an already-open pool (the caller owns and closes it).
func NewAnalytics(db *sql.DB) *Analytics { return &Analytics{db: db} }

// OpenAnalytics opens a dedicated analytics pool for dsn without pinging it
// (lazy, like the original wiring). The caller must Close the result.
func OpenAnalytics(dsn string) (*Analytics, error) {
	db, err := sql.Open("postgres", dsn)
	if err != nil {
		return nil, err
	}
	return NewAnalytics(db), nil
}

// Close releases the underlying pool.
func (a *Analytics) Close() error { return a.db.Close() }

// SessionStats aggregates sessions created within [start, end]. The averages
// are nil when no completed (or scored) session exists in the range.
func (a *Analytics) SessionStats(ctx context.Context, start, end time.Time) (total, completed int64, avgDuration, avgScore *float64, err error) {
	var dur, score sql.NullFloat64
	err = a.db.QueryRowContext(ctx, `
		SELECT COUNT(*),
		       COUNT(*) FILTER (WHERE status = 'completed'),
		       AVG(duration_seconds) FILTER (WHERE status = 'completed'),
		       AVG(overall_score) FILTER (WHERE status = 'completed')
		FROM interview_sessions
		WHERE created_at >= $1 AND created_at <= $2`, start, end).
		Scan(&total, &completed, &dur, &score)
	if err != nil {
		return 0, 0, nil, nil, err
	}
	if dur.Valid {
		v := dur.Float64
		avgDuration = &v
	}
	if score.Valid {
		v := score.Float64
		avgScore = &v
	}
	return total, completed, avgDuration, avgScore, nil
}
