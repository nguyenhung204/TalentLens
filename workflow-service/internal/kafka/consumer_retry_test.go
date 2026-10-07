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
	mu    sync.Mutex
	msgs  []kafkago.Message
	cause []error
}

func (d *dlqRecorder) publish(ctx context.Context, msg kafkago.Message, cause error) error {
	d.mu.Lock()
	defer d.mu.Unlock()
	d.msgs = append(d.msgs, msg)
	d.cause = append(d.cause, cause)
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
		readModel:       NewReadModel(),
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

func TestProcessMessage_TransientFailureRetriesThenDeadLetters(t *testing.T) {
	dlq := &dlqRecorder{}
	consumer := newRetryTestConsumer(dlq)
	committer := &fakeCommitter{}

	// No Temporal client: session.created fails with a retryable error.
	msg := eventMessage(TopicSessionCreated, "evt-1", SessionCreatedPayload{SessionID: "s-1"})
	consumer.processMessage(context.Background(), committer, msg)

	assert.Len(t, dlq.msgs, 1, "exhausted message must be dead-lettered")
	assert.Len(t, committer.committed, 1, "offset is committed only after dead-lettering")
	assert.False(t, consumer.idempotentStore.Contains("evt-1"), "failed event is not marked processed")
}

func TestProcessMessage_PermanentFailureSkipsRetries(t *testing.T) {
	dlq := &dlqRecorder{}
	consumer := newRetryTestConsumer(dlq)
	committer := &fakeCommitter{}

	msg := eventMessage(TopicCVProcessed, "evt-2", map[string]string{"userId": "u-1"}) // missing fileId
	consumer.processMessage(context.Background(), committer, msg)

	var perm *permanentError
	assert.Len(t, dlq.msgs, 1)
	assert.True(t, errors.As(dlq.cause[0], &perm), "validation failures are permanent")
	assert.Len(t, committer.committed, 1)
}

func TestProcessMessage_MissingWorkflowIsAcknowledged(t *testing.T) {
	dlq := &dlqRecorder{}
	consumer := newRetryTestConsumer(dlq)
	temporal := &mocks.Client{}
	temporal.On("SignalWorkflow", mock.Anything, "interview-s-3", "", "media_ready", mock.Anything).
		Return(serviceerror.NewNotFound("workflow execution already completed")).Once()
	consumer.temporalClient = temporal
	committer := &fakeCommitter{}

	msg := eventMessage(TopicSessionMediaReady, "evt-3", MediaReadyPayload{SessionID: "s-3", Revision: 1})
	consumer.processMessage(context.Background(), committer, msg)

	temporal.AssertExpectations(t) // exactly one attempt
	assert.Empty(t, dlq.msgs, "a completed workflow is not a failure")
	assert.Len(t, committer.committed, 1)
	assert.True(t, consumer.idempotentStore.Contains("evt-3"))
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
	msg := eventMessage(TopicSessionCreated, "evt-4", SessionCreatedPayload{SessionID: "s-4"})
	consumer.processMessage(ctx, committer, msg)

	assert.Empty(t, committer.committed, "redelivery after restart requires no commit")
	assert.Empty(t, dlq.msgs)
}
