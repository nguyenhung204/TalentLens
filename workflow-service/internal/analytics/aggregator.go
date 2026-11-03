// Package analytics computes session metrics for the Workflow Service
// GetAnalytics RPC from the interview_sessions table.
package analytics

import (
	"context"
	"errors"
	"fmt"
	"time"
)

// queryTimeout bounds one analytics aggregate so a slow or locked table
// cannot hold a gRPC handler (and a pool connection) indefinitely.
const queryTimeout = 5 * time.Second

// ErrUnavailable is returned when no analytics database is configured.
var ErrUnavailable = errors.New("analytics database unavailable")

// AnalyticsAggregate stores computed metrics for a time period. The averages
// are nil when no completed (or scored) session exists in the period, so an
// empty range is "no data", not a real 0-second / 0-point average.
type AnalyticsAggregate struct {
	TotalSessions     int64
	CompletedSessions int64
	AverageDuration   *float64
	AverageScore      *float64
	PeriodStart       time.Time
	PeriodEnd         time.Time
}

// AnalyticsResult is an alias for AnalyticsAggregate, used by the gRPC layer.
type AnalyticsResult = AnalyticsAggregate

// SessionStatsStore reads the session aggregate for a period; the Postgres
// implementation lives in internal/repository.
type SessionStatsStore interface {
	SessionStats(ctx context.Context, start, end time.Time) (total, completed int64, avgDuration, avgScore *float64, err error)
}

// Aggregator answers analytics queries from a SessionStatsStore. There is no
// in-memory fallback: an empty fallback store used to turn a DB outage into a
// successful all-zero report.
type Aggregator struct {
	store SessionStatsStore
}

// NewAggregator creates an Aggregator backed by store. A nil store makes every
// query fail with ErrUnavailable.
func NewAggregator(store SessionStatsStore) *Aggregator {
	return &Aggregator{store: store}
}

// Query computes aggregated analytics for sessions created within
// [periodStart, periodEnd]. The granularity parameter is accepted for API
// compatibility; the result is a single aggregate for the whole range.
func (a *Aggregator) Query(ctx context.Context, periodStart, periodEnd time.Time, granularity string) (*AnalyticsAggregate, error) {
	if a == nil || a.store == nil {
		return nil, ErrUnavailable
	}
	queryCtx, cancel := context.WithTimeout(ctx, queryTimeout)
	defer cancel()

	total, completed, avgDuration, avgScore, err := a.store.SessionStats(queryCtx, periodStart, periodEnd)
	if err != nil {
		return nil, fmt.Errorf("query interview_sessions analytics: %w", err)
	}
	result := AnalyticsAggregate{
		TotalSessions:     total,
		CompletedSessions: completed,
		AverageDuration:   avgDuration,
		AverageScore:      avgScore,
	}
	result.PeriodStart = periodStart
	result.PeriodEnd = periodEnd
	return &result, nil
}
