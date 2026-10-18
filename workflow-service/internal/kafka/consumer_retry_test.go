package kafka

import (
	"context"
	"encoding/json"
	"errors"
	"sync"
	"testing"
	"time"

	kafkago "github.com/segmentio/kafka-go"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/mock"
	"go.temporal.io/api/serviceerror"
	"go.temporal.io/sdk/mocks"
)

// fakeCommitter records committed offsets instead of talking to Kafka.
type fakeCommitter struct {
	mu        sync.Mutex
	committed []kafkago.Message
}

func (f *fakeCommitter) CommitMessages(ctx context.Context, msgs ...kafkago.Message) error {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.committed = append(f.committed, msgs...)
	return nil
}

type dlqRecorder struct {
	mu       sync.Mutex
	msgs     []kafkago.Message
	cause    []error
	attempts []int
	// failures makes the first N publishes fail.
	failures int
	calls    int
}

func (d *dlqRecorder) publish(ctx context.Context, msg kafkago.Message, cause error, attempts int) error {
	d.mu.Lock()
	defer d.mu.Unlock()
	d.calls++
	if d.calls <= d.failures {
		return errors.New("kafka unavailable")
	}
	d.msgs = append(d.msgs, msg)
	d.cause = append(d.cause, cause)
	d.attempts = append(d.attempts, attempts)
	return nil
}

func newRetryTestConsumer(dlq *dlqRecorder) *Consumer {
	cfg := DefaultConsumerConfig()
	cfg.HandlerMaxAttempts = 3
	cfg.HandlerInitialBackoff = time.Millisecond
	cfg.HandlerMaxBackoff = 2 * time.Millisecond
	return &Consumer{
		cfg:             cfg,
		idempotentStore: NewIdempotentStore(time.Hour, 5*time.Minute),
		publishDLQ:      dlq.publish,
	}
}

func eventMessage(topic, eventID string, payload interface{}) kafkago.Message {
	value, _ := json.Marshal(payload)
	return kafkago.Message{
		Topic:   topic,
		Value:   value,
		Headers: []kafkago.Header{{Key: "event_id", Value: []byte(eventID)}},
	}
}

func headerValue(msg kafkago.Message, key string) string {
	for _, h := range msg.Headers {
		if h.Key == key {
			return string(h.Value)
		}
	}
	return ""
}

// Without a Temporal client the signal must not be acknowledged and dropped:
// it is retried in place, then dead-lettered before the offset moves.
func TestProcessMessage_NilTemporalClientRetriesThenDeadLetters(t *testing.T) {
	for _, tc := range []struct {
		topic   string
		payload interface{}
	}{
		{TopicSessionMediaReady, MediaReadyPayload{SessionID: "s-1", Revision: 2}},
		{TopicSTTOfflineReady, OfflineReadyPayload{SessionID: "s-1"}},
	} {
		t.Run(tc.topic, func(t *testing.T) {
			dlq := &dlqRecorder{}
			consumer := newRetryTestConsumer(dlq)
			committer := &fakeCommitter{}

			consumer.processMessage(context.Background(), committer, eventMessage(tc.topic, "evt-1", tc.payload))

			if assert.Len(t, dlq.msgs, 1, "exhausted message must be dead-lettered") {
				assert.ErrorIs(t, dlq.cause[0], errTemporalUnavailable)
				assert.Equal(t, 3, dlq.attempts[0], "retried up to HandlerMaxAttempts")
			}
			assert.Len(t, committer.committed, 1, "offset is committed only after dead-lettering")
			assert.False(t, consumer.idempotentStore.Contains("evt-1"), "failed event is not marked processed")
		})
	}
}

func TestProcessMessage_SignalDeliveredAndCommitted(t *testing.T) {
	dlq := &dlqRecorder{}
	consumer := newRetryTestConsumer(dlq)
	temporal := &mocks.Client{}
	temporal.On("SignalWorkflow", mock.Anything, "interview-s-2", "", "media_ready", mock.Anything).Return(nil).Once()
	consumer.temporalClient = temporal
	committer := &fakeCommitter{}

	msg := eventMessage(TopicSessionMediaReady, "evt-2", MediaReadyPayload{SessionID: "s-2", Revision: 1})
	consumer.processMessage(context.Background(), committer, msg)
	// A redelivery in the same process is deduplicated, not re-signalled.
	consumer.processMessage(context.Background(), committer, msg)

	temporal.AssertExpectations(t)
	assert.Empty(t, dlq.msgs)
	assert.Len(t, committer.committed, 2)
}

func TestProcessMessage_PermanentFailureSkipsRetries(t *testing.T) {
	dlq := &dlqRecorder{}
	consumer := newRetryTestConsumer(dlq)
	committer := &fakeCommitter{}

	msg := eventMessage(TopicSessionMediaReady, "evt-3", map[string]int{"revision": 1}) // missing sessionId
	consumer.processMessage(context.Background(), committer, msg)

	var perm *permanentError
	if assert.Len(t, dlq.msgs, 1) {
		assert.True(t, errors.As(dlq.cause[0], &perm), "validation failures are permanent")
		assert.Equal(t, 1, dlq.attempts[0])
	}
	assert.Len(t, committer.committed, 1)
}

func TestProcessMessage_DLQMessageCarriesContractHeaders(t *testing.T) {
	msg := eventMessage(TopicSTTOfflineReady, "evt-4", OfflineReadyPayload{SessionID: "s-4"})

	dead := dlqMessage(msg, errors.New("boom"), 5)

	assert.Equal(t, TopicSTTOfflineReady+".dlq", dead.Topic)
	assert.Equal(t, msg.Value, dead.Value, "payload is preserved unchanged")
	assert.Equal(t, "evt-4", headerValue(dead, "event_id"), "original headers are kept")
	assert.Equal(t, "boom", headerValue(dead, "x-dlq-reason"))
	assert.Equal(t, TopicSTTOfflineReady, headerValue(dead, "x-dlq-source-topic"))
	assert.Equal(t, "5", headerValue(dead, "x-dlq-attempts"))
	assert.Equal(t, "workflow-service", headerValue(dead, "x-dlq-source-service"))
}

func TestDLQMessage_ReplacesStaleSourceService(t *testing.T) {
	msg := kafkago.Message{
		Topic:   TopicSTTOfflineReady,
		Headers: []kafkago.Header{{Key: "x-dlq-source-service", Value: []byte("api-gateway")}},
	}

	dead := dlqMessage(msg, errors.New("boom"), 1)

	count := 0
	for _, h := range dead.Headers {
		if h.Key == "x-dlq-source-service" {
			count++
			assert.Equal(t, "workflow-service", string(h.Value))
		}
	}
	assert.Equal(t, 1, count)
}

// A failing DLQ publish must not commit: the offset would point past a
// message that exists nowhere else. It is retried until it lands.
func TestProcessMessage_DLQPublishFailureRetriesBeforeCommit(t *testing.T) {
	dlq := &dlqRecorder{failures: 2}
	consumer := newRetryTestConsumer(dlq)
	committer := &fakeCommitter{}

	consumer.processMessage(context.Background(), committer, eventMessage(TopicSessionMediaReady, "evt-5", map[string]int{}))

	assert.Equal(t, 3, dlq.calls)
	assert.Len(t, dlq.msgs, 1)
	assert.Len(t, committer.committed, 1)
}

func TestProcessMessage_DLQPublishFailureOnShutdownLeavesUncommitted(t *testing.T) {
	dlq := &dlqRecorder{failures: 1_000_000}
	consumer := newRetryTestConsumer(dlq)
	committer := &fakeCommitter{}

	ctx, cancel := context.WithCancel(context.Background())
	go func() {
		time.Sleep(20 * time.Millisecond)
		cancel()
	}()
	consumer.processMessage(ctx, committer, eventMessage(TopicSessionMediaReady, "evt-6", map[string]int{}))

	assert.Empty(t, dlq.msgs)
	assert.Empty(t, committer.committed, "no DLQ copy means no commit")
}

func TestProcessMessage_MissingWorkflowIsAcknowledged(t *testing.T) {
	dlq := &dlqRecorder{}
	consumer := newRetryTestConsumer(dlq)
	temporal := &mocks.Client{}
	temporal.On("SignalWorkflow", mock.Anything, "interview-s-7", "", "media_ready", mock.Anything).
		Return(serviceerror.NewNotFound("workflow execution already completed")).Once()
	consumer.temporalClient = temporal
	committer := &fakeCommitter{}

	msg := eventMessage(TopicSessionMediaReady, "evt-7", MediaReadyPayload{SessionID: "s-7", Revision: 1})
	consumer.processMessage(context.Background(), committer, msg)

	temporal.AssertExpectations(t) // exactly one attempt
	assert.Empty(t, dlq.msgs, "a completed workflow is not a failure")
	assert.Len(t, committer.committed, 1)
	assert.True(t, consumer.idempotentStore.Contains("evt-7"))
}

func TestProcessMessage_ShutdownLeavesMessageUncommitted(t *testing.T) {
	dlq := &dlqRecorder{}
	consumer := newRetryTestConsumer(dlq)
	consumer.cfg.HandlerInitialBackoff = time.Hour // would block without ctx cancellation
	committer := &fakeCommitter{}

	ctx, cancel := context.WithCancel(context.Background())
	go func() {
		time.Sleep(20 * time.Millisecond)
		cancel()
	}()
	msg := eventMessage(TopicSessionMediaReady, "evt-8", MediaReadyPayload{SessionID: "s-8"})
	consumer.processMessage(ctx, committer, msg)

	assert.Empty(t, committer.committed, "redelivery after restart requires no commit")
	assert.Empty(t, dlq.msgs)
}

func TestHandleSTTOfflineReady_AcceptsSnakeCaseEnvelope(t *testing.T) {
	assert.Equal(t, "s-9", snakeCaseSessionID([]byte(`{"session_id":"s-9"}`)))
	assert.Equal(t, "s-9", snakeCaseSessionID([]byte(`{"payload":{"session_id":"s-9"}}`)))
	assert.Equal(t, "s-9", snakeCaseSessionID([]byte(`{"payload":{"sessionId":"s-9"}}`)))
	assert.Equal(t, "", snakeCaseSessionID([]byte(`not json`)))
}
