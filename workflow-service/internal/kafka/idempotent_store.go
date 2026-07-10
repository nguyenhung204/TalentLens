package kafka

import (
	"sync"
	"time"
)

const (
	// DefaultTTL is the default time-to-live for processed event IDs (1 hour).
	DefaultTTL = 1 * time.Hour

	// DefaultCleanupInterval is the default interval for cleaning up expired entries (5 minutes).
	DefaultCleanupInterval = 5 * time.Minute
)

// IdempotentStore is a thread-safe in-memory store for tracking processed event IDs.
// It prevents duplicate processing from Kafka's at-least-once delivery guarantee.
// Entries older than the configured TTL are periodically cleaned up by a background goroutine.
type IdempotentStore struct {
	mu              sync.RWMutex
	store           map[string]time.Time
	ttl             time.Duration
	cleanupInterval time.Duration
	stopCh          chan struct{}
	stopped         bool
}

// NewIdempotentStore creates a new IdempotentStore with the given TTL and cleanup interval.
// If ttl or cleanupInterval are zero, defaults are used.
func NewIdempotentStore(ttl, cleanupInterval time.Duration) *IdempotentStore {
	if ttl == 0 {
		ttl = DefaultTTL
	}
	if cleanupInterval == 0 {
		cleanupInterval = DefaultCleanupInterval
	}

	return &IdempotentStore{
		store:           make(map[string]time.Time),
		ttl:             ttl,
		cleanupInterval: cleanupInterval,
		stopCh:          make(chan struct{}),
	}
}

// Start begins the background TTL cleanup goroutine.
func (s *IdempotentStore) Start() {
	go s.cleanupLoop()
}

// Stop halts the background cleanup goroutine.
func (s *IdempotentStore) Stop() {
	s.mu.Lock()
	if s.stopped {
		s.mu.Unlock()
		return
	}
	s.stopped = true
	s.mu.Unlock()
	close(s.stopCh)
}

// Contains checks if an event_id has already been processed and hasn't expired.
func (s *IdempotentStore) Contains(eventID string) bool {
	s.mu.RLock()
	storedAt, exists := s.store[eventID]
	s.mu.RUnlock()

	if !exists {
		return false
	}

	// Check if entry has expired
	if time.Since(storedAt) > s.ttl {
		// Expired — remove it
		s.mu.Lock()
		delete(s.store, eventID)
		s.mu.Unlock()
		return false
	}

	return true
}

// MarkProcessed records an event_id as processed with the current timestamp.
func (s *IdempotentStore) MarkProcessed(eventID string) {
	s.mu.Lock()
	s.store[eventID] = time.Now()
	s.mu.Unlock()
}

// Size returns the current number of stored event IDs.
func (s *IdempotentStore) Size() int {
	s.mu.RLock()
	defer s.mu.RUnlock()
	return len(s.store)
}

// cleanupLoop periodically removes expired entries from the store.
func (s *IdempotentStore) cleanupLoop() {
	ticker := time.NewTicker(s.cleanupInterval)
	defer ticker.Stop()

	for {
		select {
		case <-s.stopCh:
			return
		case <-ticker.C:
			s.cleanupExpired()
		}
	}
}

// cleanupExpired removes all entries older than the TTL.
func (s *IdempotentStore) cleanupExpired() {
	now := time.Now()
	s.mu.Lock()
	defer s.mu.Unlock()

	for eventID, storedAt := range s.store {
		if now.Sub(storedAt) > s.ttl {
			delete(s.store, eventID)
		}
	}
}
