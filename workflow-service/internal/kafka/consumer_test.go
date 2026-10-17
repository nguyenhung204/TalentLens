package kafka

import (
	"testing"
	"time"

	kafkago "github.com/segmentio/kafka-go"
	"github.com/stretchr/testify/assert"
)

// --- IdempotentStore Tests ---

func TestIdempotentStore_MarkAndContains(t *testing.T) {
	store := NewIdempotentStore(1*time.Hour, 5*time.Minute)

	// Initially empty
	assert.False(t, store.Contains("event-1"))

	// Mark as processed
	store.MarkProcessed("event-1")
	assert.True(t, store.Contains("event-1"))

	// Other IDs are still not present
	assert.False(t, store.Contains("event-2"))
}

func TestIdempotentStore_TTLExpiry(t *testing.T) {
	// Very short TTL for testing
	store := NewIdempotentStore(50*time.Millisecond, 1*time.Hour)

	store.MarkProcessed("event-1")
	assert.True(t, store.Contains("event-1"))

	// Wait for TTL to expire
	time.Sleep(100 * time.Millisecond)

	// Should be expired now
	assert.False(t, store.Contains("event-1"))
}

func TestIdempotentStore_CleanupExpired(t *testing.T) {
	store := NewIdempotentStore(50*time.Millisecond, 1*time.Hour)

	store.MarkProcessed("event-1")
	store.MarkProcessed("event-2")
	assert.Equal(t, 2, store.Size())

	// Wait for TTL to expire
	time.Sleep(100 * time.Millisecond)

	// Add a new event that won't be expired
	store.MarkProcessed("event-3")

	// Run cleanup
	store.cleanupExpired()

	// Only the new event should remain
	assert.Equal(t, 1, store.Size())
	assert.False(t, store.Contains("event-1"))
	assert.False(t, store.Contains("event-2"))
	assert.True(t, store.Contains("event-3"))
}

func TestIdempotentStore_Size(t *testing.T) {
	store := NewIdempotentStore(1*time.Hour, 5*time.Minute)

	assert.Equal(t, 0, store.Size())

	store.MarkProcessed("a")
	store.MarkProcessed("b")
	store.MarkProcessed("c")
	assert.Equal(t, 3, store.Size())

	// Marking same event twice doesn't increase size
	store.MarkProcessed("a")
	assert.Equal(t, 3, store.Size())
}

func TestIdempotentStore_StartStop(t *testing.T) {
	store := NewIdempotentStore(1*time.Hour, 100*time.Millisecond)
	store.Start()

	// Should be able to use it
	store.MarkProcessed("event-1")
	assert.True(t, store.Contains("event-1"))

	// Stop should not panic
	store.Stop()

	// Double stop should not panic
	store.Stop()
}

// --- Helper Function Tests ---

func TestExtractEventID(t *testing.T) {
	tests := []struct {
		name     string
		headers  []kafkago.Header
		expected string
	}{
		{
			name:     "no headers",
			headers:  nil,
			expected: "",
		},
		{
			name: "event_id present",
			headers: []kafkago.Header{
				{Key: "traceparent", Value: []byte("trace-123")},
				{Key: "event_id", Value: []byte("evt-abc-123")},
			},
			expected: "evt-abc-123",
		},
		{
			name: "no event_id header",
			headers: []kafkago.Header{
				{Key: "traceparent", Value: []byte("trace-123")},
			},
			expected: "",
		},
	}

	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			result := extractEventID(tt.headers)
			assert.Equal(t, tt.expected, result)
		})
	}
}

func TestExtractSessionID(t *testing.T) {
	tests := []struct {
		name     string
		value    []byte
		expected string
	}{
		{
			name:     "valid session payload",
			value:    []byte(`{"sessionId":"sess-123","userId":"user-1"}`),
			expected: "sess-123",
		},
		{
			name:     "payload without sessionId",
			value:    []byte(`{"userId":"user-1","fileId":"file-1"}`),
			expected: "",
		},
		{
			name:     "invalid JSON",
			value:    []byte(`not json`),
			expected: "",
		},
	}

	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			msg := kafkago.Message{Value: tt.value}
			result := extractSessionID(msg)
			assert.Equal(t, tt.expected, result)
		})
	}
}

func TestParseBrokers(t *testing.T) {
	tests := []struct {
		input    string
		expected []string
	}{
		{"kafka:9092", []string{"kafka:9092"}},
		{"kafka-1:9092,kafka-2:9092,kafka-3:9092", []string{"kafka-1:9092", "kafka-2:9092", "kafka-3:9092"}},
		{" kafka-1:9092 , kafka-2:9092 ", []string{"kafka-1:9092", "kafka-2:9092"}},
		{"", []string{}},
	}

	for _, tt := range tests {
		result := parseBrokers(tt.input)
		assert.Equal(t, tt.expected, result)
	}
}

func TestDefaultConsumerConfig(t *testing.T) {
	cfg := DefaultConsumerConfig()

	assert.Equal(t, ConsumerGroupID, cfg.GroupID)
	// Only closeout signals are consumed; workflow start is owned by the
	// Gateway gRPC path and the write-only read model topics are gone.
	assert.ElementsMatch(t, []string{TopicSessionMediaReady, TopicSTTOfflineReady}, cfg.Topics)
	assert.Equal(t, DefaultTTL, cfg.IdempotentStoreTTL)
	assert.Equal(t, DefaultCleanupInterval, cfg.IdempotentStoreCleanupInterval)
}
