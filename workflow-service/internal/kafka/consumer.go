package kafka

import (
	"context"
	"errors"
	"fmt"
	"log"
	"os"
	"strconv"
	"strings"
	"time"

	kafkago "github.com/segmentio/kafka-go"
	"go.temporal.io/api/serviceerror"
	"go.temporal.io/sdk/client"

	"github.com/ai-interview/workflow-service/internal/tracing"
)

// Topics the Workflow Service subscribes to. Both carry workflow signals for
// the closeout phase; workflow start is owned by the Gateway's gRPC call.
const (
	TopicSessionMediaReady = "session.media_ready"
	TopicSTTOfflineReady   = "stt.offline.ready"
)

// ConsumerGroupID is the Kafka consumer group ID for the Workflow Service.
const ConsumerGroupID = "workflow-service-consumer"

const (
	// dlqTopicSuffix is appended to a source topic to form its dead-letter topic.
	dlqTopicSuffix = ".dlq"

	// DLQ headers shared with the other services (contracts: Kafka DLQ).
	dlqHeaderReason      = "x-dlq-reason"
	dlqHeaderSourceTopic = "x-dlq-source-topic"
	dlqHeaderAttempts    = "x-dlq-attempts"
	// dlqHeaderSourceService names the service that parked the record (read
	// by the gateway admin DLQ page).
	dlqHeaderSourceService = "x-dlq-source-service"
	dlqSourceService       = "workflow-service"

	// defaultHandlerMaxAttempts bounds in-place retries of one message before it
	// is dead-lettered. Retrying in place (instead of skipping) matters because a
	// later commit on the same partition would silently acknowledge the failed
	// offset as well.
	defaultHandlerMaxAttempts = 5

	// defaultHandlerInitialBackoff / defaultHandlerMaxBackoff shape the
	// exponential backoff between in-place handler and DLQ-publish retries.
	defaultHandlerInitialBackoff = 500 * time.Millisecond
	defaultHandlerMaxBackoff     = 8 * time.Second

	// dlqWriteTimeout bounds one DLQ publish attempt.
	dlqWriteTimeout = 10 * time.Second

	// fetchErrorBackoff spaces out reconnect attempts after a fetch error.
	fetchErrorBackoff = 1 * time.Second

	// readerMaxWait caps how long a fetch waits for MinBytes. The kafka-go
	// default (10s) combined with MinBytes>1 delayed low-volume signals such as
	// media_ready / stt.offline.ready by seconds.
	readerMaxWait = 250 * time.Millisecond

	// readerCommitInterval 0 makes CommitMessages synchronous: once it returns
	// the offset is on the broker, so a crash right after a handled message does
	// not redeliver it. These topics are low volume, so the extra round trip is
	// cheaper than relying on (in-memory) dedupe across restarts.
	readerCommitInterval = 0
)

// errTemporalUnavailable is retryable: the message stays on the partition
// (retry, then DLQ) instead of being acknowledged with its signal dropped.
var errTemporalUnavailable = errors.New("temporal client unavailable")

// permanentError marks a handler failure that retrying cannot fix (malformed
// payload, missing required fields). It is dead-lettered without retries.
type permanentError struct{ err error }

func (e *permanentError) Error() string { return e.err.Error() }
func (e *permanentError) Unwrap() error { return e.err }

// permanent wraps err so processMessage skips in-place retries.
func permanent(err error) error {
	if err == nil {
		return nil
	}
	return &permanentError{err: err}
}

// messageCommitter is the subset of *kafkago.Reader used by processMessage.
type messageCommitter interface {
	CommitMessages(ctx context.Context, msgs ...kafkago.Message) error
}

// ConsumerConfig holds configuration for the Kafka consumer.
type ConsumerConfig struct {
	// Brokers is a comma-separated list of Kafka broker addresses.
	Brokers string

	// GroupID is the consumer group ID (default: "workflow-service-consumer").
	GroupID string

	// Topics is the list of topics to subscribe to.
	Topics []string

	// IdempotentStoreTTL is the TTL for processed event IDs (default: 1 hour).
	IdempotentStoreTTL time.Duration

	// IdempotentStoreCleanupInterval is how often to run cleanup (default: 5 min).
	IdempotentStoreCleanupInterval time.Duration

	// HandlerMaxAttempts is how many times one message is handled before it is
	// dead-lettered (default: 5).
	HandlerMaxAttempts int

	// HandlerInitialBackoff is the delay before the first in-place retry
	// (default: 500ms); it doubles up to HandlerMaxBackoff (default: 8s).
	HandlerInitialBackoff time.Duration
	HandlerMaxBackoff     time.Duration
}

// DefaultConsumerConfig returns a ConsumerConfig with sensible defaults,
// reading KAFKA_BROKERS from environment.
func DefaultConsumerConfig() ConsumerConfig {
	brokers := os.Getenv("KAFKA_BROKERS")
	if brokers == "" {
		brokers = "kafka:9092"
	}

	return ConsumerConfig{
		Brokers: brokers,
		GroupID: ConsumerGroupID,
		Topics: []string{
			TopicSessionMediaReady,
			TopicSTTOfflineReady,
		},
		IdempotentStoreTTL:             DefaultTTL,
		IdempotentStoreCleanupInterval: DefaultCleanupInterval,
		HandlerMaxAttempts:             defaultHandlerMaxAttempts,
		HandlerInitialBackoff:          defaultHandlerInitialBackoff,
		HandlerMaxBackoff:              defaultHandlerMaxBackoff,
	}
}

// Consumer relays Kafka closeout events to running InterviewWorkflows as
// Temporal signals.
type Consumer struct {
	cfg             ConsumerConfig
	temporalClient  client.Client
	idempotentStore *IdempotentStore
	readers         []*kafkago.Reader
	cancelFunc      context.CancelFunc

	// dlqWriter publishes messages that exhausted their retries to
	// "<topic>.dlq". Nil until Start; tests inject publishDLQ directly.
	dlqWriter  *kafkago.Writer
	publishDLQ func(ctx context.Context, msg kafkago.Message, cause error, attempts int) error
}

// NewConsumer creates a new Kafka consumer for the Workflow Service. Start it
// only once the Temporal worker is ready; a nil client makes every signal
// fail retryably (and eventually dead-letter) rather than be dropped.
func NewConsumer(cfg ConsumerConfig, temporalClient client.Client) *Consumer {
	return &Consumer{
		cfg:             cfg,
		temporalClient:  temporalClient,
		idempotentStore: NewIdempotentStore(cfg.IdempotentStoreTTL, cfg.IdempotentStoreCleanupInterval),
	}
}

// Start begins consuming messages from all configured topics.
// It runs one goroutine per topic for concurrent consumption.
// Call Stop() to shut down gracefully.
func (c *Consumer) Start(ctx context.Context) {
	c.idempotentStore.Start()

	consumerCtx, cancel := context.WithCancel(ctx)
	c.cancelFunc = cancel

	brokers := parseBrokers(c.cfg.Brokers)

	if c.publishDLQ == nil {
		c.dlqWriter = &kafkago.Writer{
			Addr:                   kafkago.TCP(brokers...),
			Balancer:               &kafkago.Hash{},
			BatchTimeout:           5 * time.Millisecond,
			RequiredAcks:           kafkago.RequireAll,
			AllowAutoTopicCreation: true,
		}
		c.publishDLQ = c.writeDLQ
	}

	for _, topic := range c.cfg.Topics {
		reader := kafkago.NewReader(kafkago.ReaderConfig{
			Brokers: brokers,
			Topic:   topic,
			GroupID: c.cfg.GroupID,
			// Deliver as soon as any byte is available: these topics are low
			// volume and latency-sensitive (workflow signals), not bulk.
			MinBytes:       1,
			MaxBytes:       10e6, // 10MB
			MaxWait:        readerMaxWait,
			CommitInterval: readerCommitInterval,
			StartOffset:    kafkago.FirstOffset,
			// A topic created after the group joins (e.g. auto-created on first
			// publish) must trigger a rebalance; otherwise kafka-go leaves every
			// reader in the group with zero assigned partitions.
			WatchPartitionChanges: true,
		})
		c.readers = append(c.readers, reader)

		go c.consumeLoop(consumerCtx, reader, topic)
	}

	log.Printf("Workflow Service Kafka consumer started (group=%s, topics=%v, brokers=%v)",
		c.cfg.GroupID, c.cfg.Topics, brokers)
}

// Stop gracefully shuts down all Kafka readers and the idempotent store.
func (c *Consumer) Stop() {
	if c.cancelFunc != nil {
		c.cancelFunc()
	}

	for _, reader := range c.readers {
		if err := reader.Close(); err != nil {
			log.Printf("Error closing Kafka reader: %v", err)
		}
	}

	if c.dlqWriter != nil {
		if err := c.dlqWriter.Close(); err != nil {
			log.Printf("Error closing Kafka DLQ writer: %v", err)
		}
	}

	c.idempotentStore.Stop()
	log.Println("Workflow Service Kafka consumer stopped")
}

// consumeLoop is the main consumption loop for a single topic.
func (c *Consumer) consumeLoop(ctx context.Context, reader *kafkago.Reader, topic string) {
	for {
		select {
		case <-ctx.Done():
			return
		default:
		}

		msg, err := reader.FetchMessage(ctx)
		if err != nil {
			if ctx.Err() != nil {
				return
			}
			log.Printf("Error fetching message from %s: %v", topic, err)
			time.Sleep(fetchErrorBackoff)
			continue
		}

		c.processMessage(ctx, reader, msg)
	}
}

// processMessage handles a single Kafka message.
//
// A failing handler is retried in place with bounded exponential backoff. The
// offset is committed only once the message is handled, dead-lettered, or
// known to be moot (target workflow gone). Nothing is committed on shutdown
// mid-retry, nor while the DLQ publish is failing, so the message is
// redelivered instead of lost.
//
// Dedupe: the IdempotentStore is in-memory and per process, so it only
// suppresses redeliveries within one process lifetime. Correctness across
// restarts relies on the signals being idempotent in the workflow (a second
// media_ready / stt_offline_ready is ignored or re-checked by an activity).
func (c *Consumer) processMessage(ctx context.Context, reader messageCommitter, msg kafkago.Message) {
	// A message without event_id is still delivered (the signals are
	// idempotent); it just cannot be deduplicated in memory.
	eventID := extractEventID(msg.Headers)
	if eventID != "" && c.idempotentStore.Contains(eventID) {
		log.Printf("Skipping duplicate event: %s (topic=%s)", eventID, msg.Topic)
		c.commit(ctx, reader, msg, eventID)
		return
	}

	spanCtx, span := tracing.StartKafkaConsumerSpan(ctx, msg, fmt.Sprintf("kafka.consume.%s", msg.Topic), extractSessionID(msg))
	defer span.End()

	processErr, attempts, interrupted := c.handleWithRetry(ctx, spanCtx, msg, eventID)
	if interrupted {
		return
	}

	if processErr != nil {
		// Committing past a failed message is the only way to unblock the
		// partition, so the message must be in the DLQ first. Only references
		// are logged: payloads may carry PII.
		log.Printf("CRITICAL: dead-lettering event %q from %s (partition=%d offset=%d) after %d attempt(s): %v",
			eventID, msg.Topic, msg.Partition, msg.Offset, attempts, processErr)
		if !c.deadLetter(ctx, msg, processErr, attempts, eventID) {
			return
		}
	} else if eventID != "" {
		c.idempotentStore.MarkProcessed(eventID)
	}

	c.commit(ctx, reader, msg, eventID)
}

// handleWithRetry dispatches msg until it succeeds, fails permanently or runs
// out of attempts. interrupted reports a shutdown that must leave msg uncommitted.
func (c *Consumer) handleWithRetry(ctx, spanCtx context.Context, msg kafkago.Message, eventID string) (err error, attempts int, interrupted bool) {
	maxAttempts := c.cfg.HandlerMaxAttempts
	if maxAttempts <= 0 {
		maxAttempts = defaultHandlerMaxAttempts
	}
	backoff := c.initialBackoff()

	for attempts = 1; attempts <= maxAttempts; attempts++ {
		err = c.dispatch(spanCtx, msg)
		if err != nil && isMootSignalError(err) {
			log.Printf("Event %q from %s targets a missing/closed workflow; acknowledging: %v",
				eventID, msg.Topic, err)
			err = nil
		}
		var perm *permanentError
		if err == nil || errors.As(err, &perm) || attempts == maxAttempts {
			break
		}
		log.Printf("Error processing event %q from %s (attempt %d/%d, retry in %v): %v",
			eventID, msg.Topic, attempts, maxAttempts, backoff, err)
		if !sleepCtx(ctx, backoff) {
			log.Printf("Shutdown while retrying event %q from %s; leaving uncommitted", eventID, msg.Topic)
			return err, attempts, true
		}
		backoff = c.nextBackoff(backoff)
	}
	if err != nil && ctx.Err() != nil {
		// The failure may just be the shutdown cancelling the handler.
		log.Printf("Shutdown while processing event %q from %s; leaving uncommitted: %v", eventID, msg.Topic, err)
		return err, attempts, true
	}
	return err, attempts, false
}

// deadLetter publishes msg to its DLQ, retrying with backoff until it succeeds
// or the consumer shuts down. It reports whether the offset may be committed.
// Tradeoff: while Kafka rejects DLQ writes this partition stalls, which is
// preferable to committing an offset whose message exists nowhere else.
func (c *Consumer) deadLetter(ctx context.Context, msg kafkago.Message, cause error, attempts int, eventID string) bool {
	if c.publishDLQ == nil {
		log.Printf("CRITICAL: no DLQ publisher for event %q from %s; leaving uncommitted", eventID, msg.Topic)
		return false
	}
	backoff := c.initialBackoff()
	for {
		dlqErr := c.publishDLQ(ctx, msg, cause, attempts)
		if dlqErr == nil {
			return true
		}
		log.Printf("CRITICAL: DLQ publish failed for event %q from %s (partition=%d offset=%d), retry in %v: %v",
			eventID, msg.Topic, msg.Partition, msg.Offset, backoff, dlqErr)
		if !sleepCtx(ctx, backoff) {
			return false
		}
		backoff = c.nextBackoff(backoff)
	}
}

func (c *Consumer) commit(ctx context.Context, reader messageCommitter, msg kafkago.Message, eventID string) {
	if err := reader.CommitMessages(ctx, msg); err != nil {
		log.Printf("Error committing message offset (topic=%s, partition=%d, offset=%d, eventID=%q): %v",
			msg.Topic, msg.Partition, msg.Offset, eventID, err)
	}
}

func (c *Consumer) initialBackoff() time.Duration {
	if c.cfg.HandlerInitialBackoff > 0 {
		return c.cfg.HandlerInitialBackoff
	}
	return defaultHandlerInitialBackoff
}

func (c *Consumer) nextBackoff(current time.Duration) time.Duration {
	maxBackoff := c.cfg.HandlerMaxBackoff
	if maxBackoff <= 0 {
		maxBackoff = defaultHandlerMaxBackoff
	}
	if next := current * 2; next < maxBackoff {
		return next
	}
	return maxBackoff
}

// sleepCtx waits d or until ctx is done; it reports whether the full wait elapsed.
func sleepCtx(ctx context.Context, d time.Duration) bool {
	timer := time.NewTimer(d)
	defer timer.Stop()
	select {
	case <-ctx.Done():
		return false
	case <-timer.C:
		return true
	}
}

// isMootSignalError reports whether a signal failed because the target
// workflow does not exist or already completed (Temporal reports both as
// NotFound). Retrying cannot succeed and there is nothing left to deliver
// to, so the message is acknowledged.
func isMootSignalError(err error) bool {
	var notFound *serviceerror.NotFound
	return errors.As(err, &notFound)
}

// writeDLQ republishes msg unchanged to "<topic>.dlq" with the failure
// recorded in headers, so it can be inspected and replayed later.
func (c *Consumer) writeDLQ(ctx context.Context, msg kafkago.Message, cause error, attempts int) error {
	if c.dlqWriter == nil {
		return fmt.Errorf("DLQ writer not configured")
	}
	writeCtx, cancel := context.WithTimeout(ctx, dlqWriteTimeout)
	defer cancel()
	return c.dlqWriter.WriteMessages(writeCtx, dlqMessage(msg, cause, attempts))
}

// dlqMessage builds the dead-letter copy of msg: original key, value and
// headers plus the shared x-dlq-* headers.
func dlqMessage(msg kafkago.Message, cause error, attempts int) kafkago.Message {
	headers := make([]kafkago.Header, 0, len(msg.Headers)+4)
	for _, h := range msg.Headers {
		// A stale origin from an earlier dead-letter must not mislabel this one.
		if h.Key == dlqHeaderSourceService {
			continue
		}
		headers = append(headers, h)
	}
	headers = append(headers,
		kafkago.Header{Key: dlqHeaderReason, Value: []byte(cause.Error())},
		kafkago.Header{Key: dlqHeaderSourceTopic, Value: []byte(msg.Topic)},
		kafkago.Header{Key: dlqHeaderAttempts, Value: []byte(strconv.Itoa(attempts))},
		kafkago.Header{Key: dlqHeaderSourceService, Value: []byte(dlqSourceService)},
	)
	return kafkago.Message{
		Topic:   msg.Topic + dlqTopicSuffix,
		Key:     msg.Key,
		Value:   msg.Value,
		Headers: headers,
	}
}

// parseBrokers splits a comma-separated broker string into a slice.
func parseBrokers(brokers string) []string {
	parts := strings.Split(brokers, ",")
	result := make([]string, 0, len(parts))
	for _, p := range parts {
		trimmed := strings.TrimSpace(p)
		if trimmed != "" {
			result = append(result, trimmed)
		}
	}
	return result
}
