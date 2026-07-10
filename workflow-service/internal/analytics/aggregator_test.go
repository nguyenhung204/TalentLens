package analytics

import (
	"sync"
	"testing"
	"time"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

func TestNewAggregator(t *testing.T) {
	agg := NewAggregator()
	assert.NotNil(t, agg)
	assert.Empty(t, agg.events)
}

func TestRecordEvent(t *testing.T) {
	agg := NewAggregator()

	event := SessionEvent{
		SessionID: "session-1",
		Type:      EventTypeCreated,
		Timestamp: time.Now(),
	}

	agg.RecordEvent(event)
	assert.Len(t, agg.events, 1)
	assert.Equal(t, event, agg.events[0])
}

func TestQueryEmptyAggregator(t *testing.T) {
	agg := NewAggregator()

	now := time.Now()
	result := agg.Query(now.Add(-1*time.Hour), now, "daily")

	assert.Equal(t, int64(0), result.TotalSessions)
	assert.Equal(t, int64(0), result.CompletedSessions)
	assert.Equal(t, float64(0), result.AverageDuration)
	assert.Equal(t, float64(0), result.AverageScore)
}

func TestQueryCountsCreatedSessions(t *testing.T) {
	agg := NewAggregator()

	now := time.Now()
	for i := 0; i < 5; i++ {
		agg.RecordEvent(SessionEvent{
			SessionID: "session-" + string(rune('a'+i)),
			Type:      EventTypeCreated,
			Timestamp: now.Add(-time.Duration(i) * time.Minute),
		})
	}

	result := agg.Query(now.Add(-1*time.Hour), now, "daily")

	assert.Equal(t, int64(5), result.TotalSessions)
	assert.Equal(t, int64(0), result.CompletedSessions)
}

func TestQueryCountsCompletedSessions(t *testing.T) {
	agg := NewAggregator()

	now := time.Now()
	agg.RecordEvent(SessionEvent{
		SessionID: "s1",
		Type:      EventTypeCreated,
		Timestamp: now.Add(-30 * time.Minute),
	})
	agg.RecordEvent(SessionEvent{
		SessionID: "s2",
		Type:      EventTypeCreated,
		Timestamp: now.Add(-20 * time.Minute),
	})
	agg.RecordEvent(SessionEvent{
		SessionID: "s1",
		Type:      EventTypeCompleted,
		Timestamp: now.Add(-10 * time.Minute),
		Duration:  600,
		Score:     8.5,
	})

	result := agg.Query(now.Add(-1*time.Hour), now, "daily")

	assert.Equal(t, int64(2), result.TotalSessions)
	assert.Equal(t, int64(1), result.CompletedSessions)
	assert.Equal(t, 600.0, result.AverageDuration)
	assert.Equal(t, 8.5, result.AverageScore)
}

func TestQueryAverageDurationAndScore(t *testing.T) {
	agg := NewAggregator()

	now := time.Now()
	completedEvents := []SessionEvent{
		{SessionID: "s1", Type: EventTypeCompleted, Timestamp: now.Add(-15 * time.Minute), Duration: 300, Score: 7.0},
		{SessionID: "s2", Type: EventTypeCompleted, Timestamp: now.Add(-10 * time.Minute), Duration: 600, Score: 9.0},
		{SessionID: "s3", Type: EventTypeCompleted, Timestamp: now.Add(-5 * time.Minute), Duration: 900, Score: 8.0},
	}

	for _, e := range completedEvents {
		agg.RecordEvent(e)
	}

	result := agg.Query(now.Add(-1*time.Hour), now, "daily")

	assert.Equal(t, int64(3), result.CompletedSessions)
	assert.Equal(t, 600.0, result.AverageDuration) // (300 + 600 + 900) / 3 = 600
	assert.Equal(t, 8.0, result.AverageScore)      // (7.0 + 9.0 + 8.0) / 3 = 8.0
}

func TestQueryTimeRangeFiltering(t *testing.T) {
	agg := NewAggregator()

	now := time.Now()

	// Events outside the range (too old)
	agg.RecordEvent(SessionEvent{
		SessionID: "old-1",
		Type:      EventTypeCreated,
		Timestamp: now.Add(-48 * time.Hour),
	})
	agg.RecordEvent(SessionEvent{
		SessionID: "old-1",
		Type:      EventTypeCompleted,
		Timestamp: now.Add(-47 * time.Hour),
		Duration:  100,
		Score:     5.0,
	})

	// Events inside the range
	agg.RecordEvent(SessionEvent{
		SessionID: "in-range-1",
		Type:      EventTypeCreated,
		Timestamp: now.Add(-2 * time.Hour),
	})
	agg.RecordEvent(SessionEvent{
		SessionID: "in-range-1",
		Type:      EventTypeCompleted,
		Timestamp: now.Add(-1 * time.Hour),
		Duration:  500,
		Score:     9.0,
	})

	// Events outside the range (too new)
	agg.RecordEvent(SessionEvent{
		SessionID: "future-1",
		Type:      EventTypeCreated,
		Timestamp: now.Add(2 * time.Hour),
	})

	// Query only the last 24 hours
	result := agg.Query(now.Add(-24*time.Hour), now, "daily")

	assert.Equal(t, int64(1), result.TotalSessions)
	assert.Equal(t, int64(1), result.CompletedSessions)
	assert.Equal(t, 500.0, result.AverageDuration)
	assert.Equal(t, 9.0, result.AverageScore)
}

func TestQueryGranularityAccepted(t *testing.T) {
	agg := NewAggregator()

	now := time.Now()
	agg.RecordEvent(SessionEvent{
		SessionID: "s1",
		Type:      EventTypeCreated,
		Timestamp: now.Add(-5 * time.Minute),
	})

	// All granularity values should work without error
	for _, gran := range []string{"daily", "weekly", "monthly"} {
		result := agg.Query(now.Add(-1*time.Hour), now, gran)
		assert.Equal(t, int64(1), result.TotalSessions, "granularity=%s", gran)
	}
}

func TestQueryPeriodStartAndEnd(t *testing.T) {
	agg := NewAggregator()

	now := time.Now()
	agg.RecordEvent(SessionEvent{
		SessionID: "s1",
		Type:      EventTypeCreated,
		Timestamp: now,
	})

	result := agg.Query(now.Add(-1*time.Hour), now, "daily")

	assert.Equal(t, now.Add(-1*time.Hour), result.PeriodStart)
	assert.Equal(t, now, result.PeriodEnd)
}

func TestConcurrentAccess(t *testing.T) {
	agg := NewAggregator()

	now := time.Now()
	var wg sync.WaitGroup

	// Concurrent writes
	for i := 0; i < 100; i++ {
		wg.Add(1)
		go func(idx int) {
			defer wg.Done()
			agg.RecordEvent(SessionEvent{
				SessionID: "s",
				Type:      EventTypeCreated,
				Timestamp: now.Add(-time.Duration(idx) * time.Minute),
			})
		}(i)
	}

	// Concurrent reads
	for i := 0; i < 50; i++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			result := agg.Query(now.Add(-24*time.Hour), now, "daily")
			require.NotNil(t, result)
		}()
	}

	wg.Wait()

	// All 100 events should be recorded
	result := agg.Query(now.Add(-24*time.Hour), now, "daily")
	assert.Equal(t, int64(100), result.TotalSessions)
}

func TestQueryBoundaryTimestamps(t *testing.T) {
	agg := NewAggregator()

	start := time.Date(2024, 1, 1, 0, 0, 0, 0, time.UTC)
	end := time.Date(2024, 1, 2, 0, 0, 0, 0, time.UTC)

	// Event exactly at start boundary (should be included)
	agg.RecordEvent(SessionEvent{
		SessionID: "at-start",
		Type:      EventTypeCreated,
		Timestamp: start,
	})

	// Event exactly at end boundary (should be included)
	agg.RecordEvent(SessionEvent{
		SessionID: "at-end",
		Type:      EventTypeCreated,
		Timestamp: end,
	})

	// Event just before start (should be excluded)
	agg.RecordEvent(SessionEvent{
		SessionID: "before-start",
		Type:      EventTypeCreated,
		Timestamp: start.Add(-1 * time.Nanosecond),
	})

	// Event just after end (should be excluded)
	agg.RecordEvent(SessionEvent{
		SessionID: "after-end",
		Type:      EventTypeCreated,
		Timestamp: end.Add(1 * time.Nanosecond),
	})

	result := agg.Query(start, end, "daily")
	assert.Equal(t, int64(2), result.TotalSessions)
}

func TestRecordSessionCreated(t *testing.T) {
	agg := NewAggregator()

	now := time.Now()
	agg.RecordSessionCreated("session-abc", now)

	assert.Len(t, agg.events, 1)
	assert.Equal(t, "session-abc", agg.events[0].SessionID)
	assert.Equal(t, EventTypeCreated, agg.events[0].Type)
	assert.Equal(t, now, agg.events[0].Timestamp)
}

func TestRecordSessionCompleted(t *testing.T) {
	agg := NewAggregator()

	now := time.Now()
	agg.RecordSessionCompleted("session-xyz", now, 450, 7.5)

	assert.Len(t, agg.events, 1)
	assert.Equal(t, "session-xyz", agg.events[0].SessionID)
	assert.Equal(t, EventTypeCompleted, agg.events[0].Type)
	assert.Equal(t, now, agg.events[0].Timestamp)
	assert.Equal(t, 450.0, agg.events[0].Duration)
	assert.Equal(t, 7.5, agg.events[0].Score)
}

func TestConvenienceMethodsIntegration(t *testing.T) {
	agg := NewAggregator()

	now := time.Now()
	agg.RecordSessionCreated("s1", now.Add(-30*time.Minute))
	agg.RecordSessionCreated("s2", now.Add(-20*time.Minute))
	agg.RecordSessionCompleted("s1", now.Add(-10*time.Minute), 1200, 8.0)
	agg.RecordSessionCompleted("s2", now.Add(-5*time.Minute), 600, 6.0)

	result := agg.Query(now.Add(-1*time.Hour), now, "weekly")

	assert.Equal(t, int64(2), result.TotalSessions)
	assert.Equal(t, int64(2), result.CompletedSessions)
	assert.Equal(t, 900.0, result.AverageDuration) // (1200 + 600) / 2
	assert.Equal(t, 7.0, result.AverageScore)      // (8.0 + 6.0) / 2
}

func TestZeroDivisionWithNoCompletedSessions(t *testing.T) {
	agg := NewAggregator()

	now := time.Now()
	// Only created events, no completed events
	agg.RecordSessionCreated("s1", now.Add(-10*time.Minute))
	agg.RecordSessionCreated("s2", now.Add(-5*time.Minute))

	result := agg.Query(now.Add(-1*time.Hour), now, "daily")

	assert.Equal(t, int64(2), result.TotalSessions)
	assert.Equal(t, int64(0), result.CompletedSessions)
	assert.Equal(t, 0.0, result.AverageDuration) // No division by zero
	assert.Equal(t, 0.0, result.AverageScore)    // No division by zero
}
