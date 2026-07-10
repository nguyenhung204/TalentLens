package analytics

import (
	"math"
	"testing"
	"time"

	"pgregory.net/rapid"
)

// **Validates: Requirements 13.1, 13.4**
// Property 17: Analytics Aggregation Correctness
// For any set of session lifecycle events within a specified time range, the computed aggregates
// SHALL satisfy:
// - totalSessions equals the count of session_created events
// - completedSessions equals the count of session_completed events
// - averageDuration equals the arithmetic mean of all completed session durations
// - averageScore equals the arithmetic mean of all completed session scores
// - Events outside the specified time range SHALL not contribute to the aggregation

// --- Custom rapid generators ---

// genSessionID generates a realistic session identifier for comprehensible shrunk examples.
func genSessionID() *rapid.Generator[string] {
	return rapid.Custom[string](func(t *rapid.T) string {
		return rapid.StringMatching(`sess-[a-z0-9]{4,8}`).Draw(t, "sessionID")
	})
}

// genTimestamp generates a timestamp within a broad range around a base time.
// The distribution covers before, within, and after a typical query window.
func genTimestamp(base time.Time) *rapid.Generator[time.Time] {
	return rapid.Custom[time.Time](func(t *rapid.T) time.Time {
		// Offset in seconds: -72 hours to +72 hours from base
		offsetSecs := rapid.IntRange(-72*3600, 72*3600).Draw(t, "offsetSecs")
		return base.Add(time.Duration(offsetSecs) * time.Second)
	})
}

// genDuration generates a realistic session duration in seconds (1 to 7200).
func genDuration() *rapid.Generator[float64] {
	return rapid.Custom[float64](func(t *rapid.T) float64 {
		// Duration between 1 and 7200 seconds (up to 2 hours)
		return float64(rapid.IntRange(1, 7200).Draw(t, "duration"))
	})
}

// genScore generates a realistic session score between 0.0 and 10.0.
func genScore() *rapid.Generator[float64] {
	return rapid.Custom[float64](func(t *rapid.T) float64 {
		// Score from 0 to 100 then divide by 10 for one decimal place precision
		return float64(rapid.IntRange(0, 100).Draw(t, "score")) / 10.0
	})
}

// genSessionEvent generates a single SessionEvent with realistic fields.
func genSessionEvent(base time.Time) *rapid.Generator[SessionEvent] {
	return rapid.Custom[SessionEvent](func(t *rapid.T) SessionEvent {
		eventType := rapid.SampledFrom([]EventType{EventTypeCreated, EventTypeCompleted}).Draw(t, "eventType")
		sessionID := genSessionID().Draw(t, "sessionID")
		timestamp := genTimestamp(base).Draw(t, "timestamp")

		event := SessionEvent{
			SessionID: sessionID,
			Type:      eventType,
			Timestamp: timestamp,
		}

		if eventType == EventTypeCompleted {
			event.Duration = genDuration().Draw(t, "duration")
			event.Score = genScore().Draw(t, "score")
		}

		return event
	})
}

// genSessionEvents generates a slice of session events with realistic time distributions.
func genSessionEvents(base time.Time) *rapid.Generator[[]SessionEvent] {
	return rapid.Custom[[]SessionEvent](func(t *rapid.T) []SessionEvent {
		count := rapid.IntRange(0, 50).Draw(t, "eventCount")
		events := make([]SessionEvent, count)
		for i := 0; i < count; i++ {
			events[i] = genSessionEvent(base).Draw(t, "event")
		}
		return events
	})
}

// genTimeRange generates a query time range [start, end] around the base time.
func genTimeRange(base time.Time) *rapid.Generator[[2]time.Time] {
	return rapid.Custom[[2]time.Time](func(t *rapid.T) [2]time.Time {
		// Start offset: between -48 hours and 0 from base
		startOffset := rapid.IntRange(-48*3600, 0).Draw(t, "startOffset")
		// End offset: between start offset and +48 hours from base
		endOffset := rapid.IntRange(startOffset, 48*3600).Draw(t, "endOffset")

		start := base.Add(time.Duration(startOffset) * time.Second)
		end := base.Add(time.Duration(endOffset) * time.Second)
		return [2]time.Time{start, end}
	})
}

// --- Helper functions ---

// isInRange checks whether a timestamp is within [start, end] (inclusive).
func isInRange(ts, start, end time.Time) bool {
	return !ts.Before(start) && !ts.After(end)
}

// floatEquals compares two floats with tolerance for floating point arithmetic.
func floatEquals(a, b float64) bool {
	if a == b {
		return true
	}
	return math.Abs(a-b) < 1e-9
}

// --- Property tests ---

func TestProperty_TotalSessionsEqualsCreatedEventCount(t *testing.T) {
	// Property: totalSessions equals the count of session_created events within the time range
	base := time.Date(2024, 6, 15, 12, 0, 0, 0, time.UTC)

	rapid.Check(t, func(t *rapid.T) {
		events := genSessionEvents(base).Draw(t, "events")
		timeRange := genTimeRange(base).Draw(t, "timeRange")
		periodStart, periodEnd := timeRange[0], timeRange[1]

		agg := NewAggregator()
		for _, e := range events {
			agg.RecordEvent(e)
		}

		result := agg.Query(periodStart, periodEnd, "daily")

		// Compute expected totalSessions (count of Created events in range)
		var expectedTotal int64
		for _, e := range events {
			if e.Type == EventTypeCreated && isInRange(e.Timestamp, periodStart, periodEnd) {
				expectedTotal++
			}
		}

		if result.TotalSessions != expectedTotal {
			t.Fatalf("totalSessions mismatch: got %d, expected %d (events=%d, range=[%v, %v])",
				result.TotalSessions, expectedTotal, len(events), periodStart, periodEnd)
		}
	})
}

func TestProperty_CompletedSessionsEqualsCompletedEventCount(t *testing.T) {
	// Property: completedSessions equals the count of session_completed events within the time range
	base := time.Date(2024, 6, 15, 12, 0, 0, 0, time.UTC)

	rapid.Check(t, func(t *rapid.T) {
		events := genSessionEvents(base).Draw(t, "events")
		timeRange := genTimeRange(base).Draw(t, "timeRange")
		periodStart, periodEnd := timeRange[0], timeRange[1]

		agg := NewAggregator()
		for _, e := range events {
			agg.RecordEvent(e)
		}

		result := agg.Query(periodStart, periodEnd, "daily")

		// Compute expected completedSessions
		var expectedCompleted int64
		for _, e := range events {
			if e.Type == EventTypeCompleted && isInRange(e.Timestamp, periodStart, periodEnd) {
				expectedCompleted++
			}
		}

		if result.CompletedSessions != expectedCompleted {
			t.Fatalf("completedSessions mismatch: got %d, expected %d (events=%d, range=[%v, %v])",
				result.CompletedSessions, expectedCompleted, len(events), periodStart, periodEnd)
		}
	})
}

func TestProperty_AverageDurationIsArithmeticMean(t *testing.T) {
	// Property: averageDuration equals the arithmetic mean of all completed session durations in range
	base := time.Date(2024, 6, 15, 12, 0, 0, 0, time.UTC)

	rapid.Check(t, func(t *rapid.T) {
		events := genSessionEvents(base).Draw(t, "events")
		timeRange := genTimeRange(base).Draw(t, "timeRange")
		periodStart, periodEnd := timeRange[0], timeRange[1]

		agg := NewAggregator()
		for _, e := range events {
			agg.RecordEvent(e)
		}

		result := agg.Query(periodStart, periodEnd, "daily")

		// Compute expected average duration
		var totalDuration float64
		var completedCount int64
		for _, e := range events {
			if e.Type == EventTypeCompleted && isInRange(e.Timestamp, periodStart, periodEnd) {
				totalDuration += e.Duration
				completedCount++
			}
		}

		var expectedAvgDuration float64
		if completedCount > 0 {
			expectedAvgDuration = totalDuration / float64(completedCount)
		}

		if !floatEquals(result.AverageDuration, expectedAvgDuration) {
			t.Fatalf("averageDuration mismatch: got %f, expected %f (completedCount=%d, totalDuration=%f)",
				result.AverageDuration, expectedAvgDuration, completedCount, totalDuration)
		}
	})
}

func TestProperty_AverageScoreIsArithmeticMean(t *testing.T) {
	// Property: averageScore equals the arithmetic mean of all completed session scores in range
	base := time.Date(2024, 6, 15, 12, 0, 0, 0, time.UTC)

	rapid.Check(t, func(t *rapid.T) {
		events := genSessionEvents(base).Draw(t, "events")
		timeRange := genTimeRange(base).Draw(t, "timeRange")
		periodStart, periodEnd := timeRange[0], timeRange[1]

		agg := NewAggregator()
		for _, e := range events {
			agg.RecordEvent(e)
		}

		result := agg.Query(periodStart, periodEnd, "daily")

		// Compute expected average score
		var totalScore float64
		var completedCount int64
		for _, e := range events {
			if e.Type == EventTypeCompleted && isInRange(e.Timestamp, periodStart, periodEnd) {
				totalScore += e.Score
				completedCount++
			}
		}

		var expectedAvgScore float64
		if completedCount > 0 {
			expectedAvgScore = totalScore / float64(completedCount)
		}

		if !floatEquals(result.AverageScore, expectedAvgScore) {
			t.Fatalf("averageScore mismatch: got %f, expected %f (completedCount=%d, totalScore=%f)",
				result.AverageScore, expectedAvgScore, completedCount, totalScore)
		}
	})
}

func TestProperty_EventsOutsideRangeDoNotContribute(t *testing.T) {
	// Property: Events outside the specified time range SHALL not contribute to the aggregation.
	// Strategy: generate events that are ALL outside the query range, verify all metrics are zero.
	base := time.Date(2024, 6, 15, 12, 0, 0, 0, time.UTC)

	rapid.Check(t, func(t *rapid.T) {
		// Generate a query range
		timeRange := genTimeRange(base).Draw(t, "timeRange")
		periodStart, periodEnd := timeRange[0], timeRange[1]

		// Generate events that are strictly outside the range
		count := rapid.IntRange(1, 30).Draw(t, "eventCount")
		agg := NewAggregator()

		for i := 0; i < count; i++ {
			sessionID := genSessionID().Draw(t, "sessionID")
			eventType := rapid.SampledFrom([]EventType{EventTypeCreated, EventTypeCompleted}).Draw(t, "eventType")

			// Choose timestamp outside range: either before start or after end
			var timestamp time.Time
			if rapid.Bool().Draw(t, "beforeStart") {
				// 1 second to 48 hours before start
				offset := rapid.IntRange(1, 48*3600).Draw(t, "beforeOffset")
				timestamp = periodStart.Add(-time.Duration(offset) * time.Second)
			} else {
				// 1 second to 48 hours after end
				offset := rapid.IntRange(1, 48*3600).Draw(t, "afterOffset")
				timestamp = periodEnd.Add(time.Duration(offset) * time.Second)
			}

			event := SessionEvent{
				SessionID: sessionID,
				Type:      eventType,
				Timestamp: timestamp,
			}
			if eventType == EventTypeCompleted {
				event.Duration = genDuration().Draw(t, "duration")
				event.Score = genScore().Draw(t, "score")
			}
			agg.RecordEvent(event)
		}

		result := agg.Query(periodStart, periodEnd, "daily")

		if result.TotalSessions != 0 {
			t.Fatalf("expected totalSessions=0 for out-of-range events, got %d", result.TotalSessions)
		}
		if result.CompletedSessions != 0 {
			t.Fatalf("expected completedSessions=0 for out-of-range events, got %d", result.CompletedSessions)
		}
		if result.AverageDuration != 0 {
			t.Fatalf("expected averageDuration=0 for out-of-range events, got %f", result.AverageDuration)
		}
		if result.AverageScore != 0 {
			t.Fatalf("expected averageScore=0 for out-of-range events, got %f", result.AverageScore)
		}
	})
}
