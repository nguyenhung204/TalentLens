// Package analytics computes session metrics for the Workflow Service
// GetAnalytics RPC from the interview_sessions table.
package analytics

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"time"
)

// queryTimeout bounds one analytics aggregate so a slow or locked table
// cannot hold a gRPC handler (and a pool connection) indefinitely.
const queryTimeout = 5 * time.Second

// ErrUnavailable is returned when no analytics database is configured.
var ErrUnavailable = errors.New("analytics database unavailable")

// AnalyticsAggregate stores computed metrics for a time period.
type AnalyticsAggregate struct {
	TotalSessions     int64
	CompletedSessions int64
	AverageDuration   float64
	AverageScore      float64
	PeriodStart       time.Time
	PeriodEnd         time.Time
}

// AnalyticsResult is an alias for AnalyticsAggregate, used by the gRPC layer.
type AnalyticsResult = AnalyticsAggregate

// Aggregator answers analytics queries from Postgres. There is no in-memory
// fallback: an empty fallback store used to turn a DB outage into a
// successful all-zero report.
type Aggregator struct {
	db *sql.DB
}

// NewAggregator creates an Aggregator backed by db. A nil db makes every
// query fail with ErrUnavailable.
func NewAggregator(db *sql.DB) *Aggregator {
	return &Aggregator{db: db}
}

// Query computes aggregated analytics for sessions created within
// [periodStart, periodEnd]. The granularity parameter is accepted for API
// compatibility; the result is a single aggregate for the whole range.
func (a *Aggregator) Query(ctx context.Context, periodStart, periodEnd time.Time, granularity string) (*AnalyticsAggregate, error) {
	if a == nil || a.db == nil {
		return nil, ErrUnavailable
	}
	queryCtx, cancel := context.WithTimeout(ctx, queryTimeout)
	defer cancel()

	var result AnalyticsAggregate
	err := a.db.QueryRowContext(queryCtx, `
		SELECT COUNT(*),
		       COUNT(*) FILTER (WHERE status = 'completed'),
		       COALESCE(AVG(duration_seconds) FILTER (WHERE status = 'completed'), 0),
		       COALESCE(AVG(overall_score) FILTER (WHERE status = 'completed'), 0)
		FROM interview_sessions
		WHERE created_at >= $1 AND created_at <= $2`, periodStart, periodEnd).
		Scan(&result.TotalSessions, &result.CompletedSessions, &result.AverageDuration, &result.AverageScore)
	if err != nil {
		return nil, fmt.Errorf("query interview_sessions analytics: %w", err)
	}
	result.PeriodStart = periodStart
	result.PeriodEnd = periodEnd
	return &result, nil
}
