// Package analytics provides session lifecycle event aggregation for the
// Workflow Service. It stores individual session records in memory and supports
// time-range filtered queries for computing metrics (total sessions, completed
// sessions, average duration, average scores).
package analytics

import (
	"sync"
	"time"
)

// SessionEvent represents a session lifecycle event consumed from Kafka.
type SessionEvent struct {
	SessionID string
	Type      EventType
	Timestamp time.Time
	// Duration in seconds (only relevant for completed events)
	Duration float64
	// Score (only relevant for completed events)
	Score float64
}

// EventType distinguishes session lifecycle event types.
type EventType string

const (
	EventTypeCreated   EventType = "session_created"
	EventTypeCompleted EventType = "session_completed"
)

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

// Aggregator stores session lifecycle events and computes analytics on demand.
// It is thread-safe and designed to be fed events from the Kafka consumer.
type Aggregator struct {
	mu     sync.RWMutex
	events []SessionEvent
}

// NewAggregator creates a new Aggregator instance.
func NewAggregator() *Aggregator {
	return &Aggregator{
		events: make([]SessionEvent, 0),
	}
}

// RecordEvent adds a session lifecycle event to the aggregator's store.
// This method is safe for concurrent use.
func (a *Aggregator) RecordEvent(event SessionEvent) {
	a.mu.Lock()
	defer a.mu.Unlock()
	a.events = append(a.events, event)
}

// RecordSessionCreated records a session creation event.
// This is a convenience wrapper around RecordEvent for use by the Kafka consumer.
func (a *Aggregator) RecordSessionCreated(sessionID string, createdAt time.Time) {
	a.RecordEvent(SessionEvent{
		SessionID: sessionID,
		Type:      EventTypeCreated,
		Timestamp: createdAt,
	})
}

// RecordSessionCompleted records a session completion event with duration and score.
// This is a convenience wrapper around RecordEvent for use by the Kafka consumer.
func (a *Aggregator) RecordSessionCompleted(sessionID string, completedAt time.Time, durationSeconds int, score float64) {
	a.RecordEvent(SessionEvent{
		SessionID: sessionID,
		Type:      EventTypeCompleted,
		Timestamp: completedAt,
		Duration:  float64(durationSeconds),
		Score:     score,
	})
}

// Query computes aggregated analytics for events within the specified time range.
// The granularity parameter is accepted for API compatibility but the current
// implementation returns a single aggregate for the entire range. The Kafka
// consumer (built in parallel) will feed events to this aggregator.
//
// Computation completes in O(n) time where n is the total number of stored events,
// well within the 10-second requirement for any reasonable event volume.
func (a *Aggregator) Query(periodStart, periodEnd time.Time, granularity string) *AnalyticsAggregate {
	a.mu.RLock()
	defer a.mu.RUnlock()

	var (
		totalSessions     int64
		completedSessions int64
		totalDuration     float64
		totalScore        float64
	)

	for _, event := range a.events {
		// Filter: event must be within [periodStart, periodEnd]
		if event.Timestamp.Before(periodStart) || event.Timestamp.After(periodEnd) {
			continue
		}

		switch event.Type {
		case EventTypeCreated:
			totalSessions++
		case EventTypeCompleted:
			completedSessions++
			totalDuration += event.Duration
			totalScore += event.Score
		}
	}

	var avgDuration, avgScore float64
	if completedSessions > 0 {
		avgDuration = totalDuration / float64(completedSessions)
		avgScore = totalScore / float64(completedSessions)
	}

	return &AnalyticsAggregate{
		TotalSessions:     totalSessions,
		CompletedSessions: completedSessions,
		AverageDuration:   avgDuration,
		AverageScore:      avgScore,
		PeriodStart:       periodStart,
		PeriodEnd:         periodEnd,
	}
}
