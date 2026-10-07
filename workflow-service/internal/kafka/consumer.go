package kafka

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log"
	"os"
	"strings"
	"time"

	kafkago "github.com/segmentio/kafka-go"
	enumspb "go.temporal.io/api/enums/v1"
	"go.temporal.io/api/serviceerror"
	"go.temporal.io/sdk/client"

	"github.com/ai-interview/workflow-service/internal/tracing"
	"github.com/ai-interview/workflow-service/internal/worker"
)

// Topics the Workflow Service subscribes to.
const (
	TopicSessionCreated     = "session.created"
	TopicSessionMediaReady  = "session.media_ready"
	TopicSTTOfflineReady    = "stt.offline.ready"
	TopicCVProcessed        = "cv.processed"
	TopicJDAnalyzed         = "job_description.analyzed"
	TopicUserProfileChanged = "user.profile.changed"
)

// ConsumerGroupID is the Kafka consumer group ID for the Workflow Service.
const ConsumerGroupID = "workflow-service-consumer"

const (
	// dlqTopicSuffix is appended to a source topic to form its dead-letter topic.
	dlqTopicSuffix = ".dlq"

	// defaultHandlerMaxAttempts bounds in-place retries of one message before it
	// is dead-lettered. Retrying in place (instead of skipping) matters because a
	// later commit on the same partition would silently acknowledge the failed
	// offset as well.
	defaultHandlerMaxAttempts = 5

	// defaultHandlerInitialBackoff / defaultHandlerMaxBackoff shape the
	// exponential backoff between in-place handler retries.
	defaultHandlerInitialBackoff = 500 * time.Millisecond
	defaultHandlerMaxBackoff     = 8 * time.Second

	// readerMaxWait caps how long a fetch waits for MinBytes. The kafka-go
	// default (10s) combined with MinBytes>1 delayed low-volume signals such as
	// media_ready / stt.offline.ready by seconds.
	readerMaxWait = 250 * time.Millisecond
)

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

// WorkflowStarter is a function type that starts an InterviewWorkflow via Temporal.
// This abstraction avoids a direct dependency on the workflow package (which would
// cause an import cycle since workflow already depends on kafka for the producer).
type WorkflowStarter func(ctx context.Context, temporalClient client.Client, payload SessionCreatedPayload) error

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
		// session.created is intentionally omitted — workflows start only via
		// gRPC InitiateWorkflow from the API Gateway (avoids dual start).
		Topics: []string{
			TopicCVProcessed,
			TopicJDAnalyzed,
			TopicUserProfileChanged,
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

// Consumer is the Kafka consumer for the Workflow Service.
// It subscribes to domain events and updates the read model for them. Workflow
// startup is owned by the API Gateway's gRPC/outbox reconciliation path.
type Consumer struct {
	cfg             ConsumerConfig
	temporalClient  client.Client
	workflowStarter WorkflowStarter
	idempotentStore *IdempotentStore
	readModel       *ReadModel
	readers         []*kafkago.Reader
	cancelFunc      context.CancelFunc

	// dlqWriter publishes messages that exhausted their retries to
	// "<topic>.dlq". Nil until Start; tests inject publishDLQ directly.
	dlqWriter  *kafkago.Writer
	publishDLQ func(ctx context.Context, msg kafkago.Message, cause error) error
}

// NewConsumer creates a new Kafka consumer for the Workflow Service.
// The temporalClient is used to start InterviewWorkflow instances when session.created events arrive.
// The workflowStarter function handles the actual workflow creation (avoids import cycle with workflow pkg).
// If temporalClient is nil, session.created events will be logged but not processed.
func NewConsumer(cfg ConsumerConfig, temporalClient client.Client, readModel *ReadModel, workflowStarter WorkflowStarter) *Consumer {
	store := NewIdempotentStore(cfg.IdempotentStoreTTL, cfg.IdempotentStoreCleanupInterval)

	return &Consumer{
		cfg:             cfg,
		temporalClient:  temporalClient,
		workflowStarter: workflowStarter,
		idempotentStore: store,
		readModel:       readModel,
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

	// Create a reader per topic for concurrent consumption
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
			CommitInterval: 1 * time.Second,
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

// ReadModel returns the consumer's read model for external access.
func (c *Consumer) ReadModel() *ReadModel {
	return c.readModel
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
				// Context cancelled — shutting down
				return
			}
			log.Printf("Error fetching message from %s: %v", topic, err)
			time.Sleep(1 * time.Second)
			continue
		}

		c.processMessage(ctx, reader, msg)
	}
}

// processMessage handles a single Kafka message with idempotent processing.
//
// A failing handler is retried in place with bounded exponential backoff. The
// offset is committed only once the message is handled, dead-lettered, or
// known to be moot (target workflow gone). On shutdown mid-retry nothing is
// committed, so the message is redelivered to the next consumer.
func (c *Consumer) processMessage(ctx context.Context, reader messageCommitter, msg kafkago.Message) {
	// Extract event_id from headers for idempotency
	eventID := extractEventID(msg.Headers)
	if eventID == "" {
		log.Printf("Message on %s missing event_id header, skipping", msg.Topic)
		// Commit to avoid reprocessing messages without event_id
		_ = reader.CommitMessages(ctx, msg)
		return
	}

	// Idempotent check: skip if already processed
	if c.idempotentStore.Contains(eventID) {
		log.Printf("Skipping duplicate event: %s (topic=%s)", eventID, msg.Topic)
		_ = reader.CommitMessages(ctx, msg)
		return
	}

	// Extract trace context from Kafka headers for distributed tracing
	spanCtx, span := tracing.StartKafkaConsumerSpan(ctx, msg, fmt.Sprintf("kafka.consume.%s", msg.Topic), extractSessionID(msg))
	defer span.End()

	maxAttempts := c.cfg.HandlerMaxAttempts
	if maxAttempts <= 0 {
		maxAttempts = defaultHandlerMaxAttempts
	}
	backoff := c.cfg.HandlerInitialBackoff
	if backoff <= 0 {
		backoff = defaultHandlerInitialBackoff
	}
	maxBackoff := c.cfg.HandlerMaxBackoff
	if maxBackoff <= 0 {
		maxBackoff = defaultHandlerMaxBackoff
	}

	var processErr error
	for attempt := 1; attempt <= maxAttempts; attempt++ {
		processErr = c.dispatch(spanCtx, msg)
		if processErr != nil && isMootSignalError(processErr) {
			log.Printf("Event %s from %s targets a missing/closed workflow; acknowledging: %v",
				eventID, msg.Topic, processErr)
			processErr = nil
		}
		if processErr == nil {
			break
		}
		var perm *permanentError
		if errors.As(processErr, &perm) || attempt == maxAttempts {
			break
		}
		log.Printf("Error processing event %s from %s (attempt %d/%d, retry in %v): %v",
			eventID, msg.Topic, attempt, maxAttempts, backoff, processErr)
		select {
		case <-ctx.Done():
			log.Printf("Shutdown while retrying event %s from %s; leaving uncommitted", eventID, msg.Topic)
			return
		case <-time.After(backoff):
		}
		backoff *= 2
		if backoff > maxBackoff {
			backoff = maxBackoff
		}
	}

	if processErr != nil {
		if ctx.Err() != nil {
			// The failure may just be the shutdown cancelling the handler.
			log.Printf("Shutdown while processing event %s from %s; leaving uncommitted: %v",
				eventID, msg.Topic, processErr)
			return
		}
		// Committing past a failed message is the only way to unblock the
		// partition, so make sure the payload survives somewhere first.
		log.Printf("CRITICAL: dead-lettering event %s from %s (partition=%d offset=%d key=%s) after error: %v; payload=%s",
			eventID, msg.Topic, msg.Partition, msg.Offset, string(msg.Key), processErr, string(msg.Value))
		if c.publishDLQ != nil {
			if dlqErr := c.publishDLQ(ctx, msg, processErr); dlqErr != nil {
				log.Printf("CRITICAL: DLQ publish failed for event %s from %s: %v (payload logged above)",
					eventID, msg.Topic, dlqErr)
			}
		}
	} else {
		// Mark as processed after successful handling
		c.idempotentStore.MarkProcessed(eventID)
	}

	// Commit the message offset
	if err := reader.CommitMessages(ctx, msg); err != nil {
		log.Printf("Error committing message offset (topic=%s, eventID=%s): %v", msg.Topic, eventID, err)
	}
}

// dispatch routes one message to its topic handler.
func (c *Consumer) dispatch(ctx context.Context, msg kafkago.Message) error {
	switch msg.Topic {
	case TopicSessionCreated:
		return c.handleSessionCreated(ctx, msg)
	case TopicCVProcessed:
		return c.handleCVProcessed(ctx, msg)
	case TopicJDAnalyzed:
		return c.handleJDAnalyzed(ctx, msg)
	case TopicUserProfileChanged:
		return c.handleUserProfileChanged(ctx, msg)
	case TopicSessionMediaReady:
		return c.handleSessionMediaReady(ctx, msg)
	case TopicSTTOfflineReady:
		return c.handleSTTOfflineReady(ctx, msg)
	default:
		log.Printf("Unknown topic: %s", msg.Topic)
		return nil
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
func (c *Consumer) writeDLQ(ctx context.Context, msg kafkago.Message, cause error) error {
	if c.dlqWriter == nil {
		return fmt.Errorf("DLQ writer not configured")
	}
	headers := make([]kafkago.Header, 0, len(msg.Headers)+4)
	headers = append(headers, msg.Headers...)
	headers = append(headers,
		kafkago.Header{Key: "dlq_source_topic", Value: []byte(msg.Topic)},
		kafkago.Header{Key: "dlq_source_partition", Value: []byte(fmt.Sprint(msg.Partition))},
		kafkago.Header{Key: "dlq_source_offset", Value: []byte(fmt.Sprint(msg.Offset))},
		kafkago.Header{Key: "dlq_error", Value: []byte(cause.Error())},
	)
	writeCtx, cancel := context.WithTimeout(ctx, 10*time.Second)
	defer cancel()
	return c.dlqWriter.WriteMessages(writeCtx, kafkago.Message{
		Topic:   msg.Topic + dlqTopicSuffix,
		Key:     msg.Key,
		Value:   msg.Value,
		Headers: headers,
	})
}

// handleSessionCreated triggers an InterviewWorkflow via Temporal when a session.created event arrives.
func (c *Consumer) handleSessionCreated(ctx context.Context, msg kafkago.Message) error {
	var payload SessionCreatedPayload
	if err := json.Unmarshal(msg.Value, &payload); err != nil {
		return permanent(fmt.Errorf("failed to unmarshal session.created payload: %w", err))
	}

	if payload.SessionID == "" {
		return permanent(fmt.Errorf("session.created event missing sessionId"))
	}

	if c.temporalClient == nil {
		return fmt.Errorf("Temporal client not available; leaving session.created uncommitted for session %s", payload.SessionID)
	}

	if c.workflowStarter == nil {
		return fmt.Errorf("workflow starter not configured; leaving session.created uncommitted for session %s", payload.SessionID)
	}

	log.Printf("Triggering InterviewWorkflow for session %s (user=%s, jd=%s, cv=%s)",
		payload.SessionID, payload.UserID, payload.JDID, payload.CVID)

	if err := c.workflowStarter(ctx, c.temporalClient, payload); err != nil {
		var alreadyStarted *serviceerror.WorkflowExecutionAlreadyStarted
		if errors.As(err, &alreadyStarted) {
			log.Printf("InterviewWorkflow already exists for session %s; treating durable start as complete", payload.SessionID)
			return nil
		}
		return fmt.Errorf("failed to start InterviewWorkflow for session %s: %w", payload.SessionID, err)
	}

	log.Printf("InterviewWorkflow started for session %s", payload.SessionID)
	return nil
}

// handleCVProcessed updates the read model with processed CV data.
func (c *Consumer) handleCVProcessed(ctx context.Context, msg kafkago.Message) error {
	var payload CVProcessedPayload
	if err := json.Unmarshal(msg.Value, &payload); err != nil {
		return permanent(fmt.Errorf("failed to unmarshal cv.processed payload: %w", err))
	}

	if payload.UserID == "" || payload.FileID == "" {
		return permanent(fmt.Errorf("cv.processed event missing required fields (userId=%s, fileId=%s)", payload.UserID, payload.FileID))
	}

	c.readModel.ApplyCVProcessed(payload.UserID, payload.FileID, payload.StructuredData)
	log.Printf("Read model updated: cv.processed (userId=%s, fileId=%s)", payload.UserID, payload.FileID)
	return nil
}

// handleJDAnalyzed updates the read model with analyzed job description data.
func (c *Consumer) handleJDAnalyzed(ctx context.Context, msg kafkago.Message) error {
	var payload JDAnalyzedPayload
	if err := json.Unmarshal(msg.Value, &payload); err != nil {
		return permanent(fmt.Errorf("failed to unmarshal job_description.analyzed payload: %w", err))
	}

	if payload.JDID == "" {
		return permanent(fmt.Errorf("job_description.analyzed event missing jdId"))
	}

	c.readModel.ApplyJDAnalyzed(payload.JDID, payload.Competencies, payload.Skills)
	log.Printf("Read model updated: job_description.analyzed (jdId=%s)", payload.JDID)
	return nil
}

// handleUserProfileChanged updates the read model with user profile changes.
func (c *Consumer) handleUserProfileChanged(ctx context.Context, msg kafkago.Message) error {
	var payload UserProfileChangedPayload
	if err := json.Unmarshal(msg.Value, &payload); err != nil {
		return permanent(fmt.Errorf("failed to unmarshal user.profile.changed payload: %w", err))
	}

	if payload.UserID == "" {
		return permanent(fmt.Errorf("user.profile.changed event missing userId"))
	}

	timestamp := time.Now()
	if payload.Timestamp != "" {
		if parsed, err := time.Parse(time.RFC3339, payload.Timestamp); err == nil {
			timestamp = parsed
		}
	}

	c.readModel.ApplyUserProfileChanged(payload.UserID, payload.Fields, timestamp)
	log.Printf("Read model updated: user.profile.changed (userId=%s)", payload.UserID)
	return nil
}

// MediaReadyPayload is the payload for session.media_ready events.
type MediaReadyPayload struct {
	SessionID string `json:"sessionId"`
	Revision  int    `json:"revision"`
}

// handleSessionMediaReady signals the running InterviewWorkflow that media is ready.
func (c *Consumer) handleSessionMediaReady(ctx context.Context, msg kafkago.Message) error {
	var payload MediaReadyPayload
	if err := json.Unmarshal(msg.Value, &payload); err != nil {
		var envelope struct {
			Payload MediaReadyPayload `json:"payload"`
		}
		if err2 := json.Unmarshal(msg.Value, &envelope); err2 != nil {
			return permanent(fmt.Errorf("failed to unmarshal session.media_ready: %w", err))
		}
		payload = envelope.Payload
	}

	if payload.SessionID == "" {
		return permanent(fmt.Errorf("session.media_ready missing sessionId"))
	}

	if c.temporalClient == nil {
		log.Printf("Temporal unavailable, cannot signal media_ready for session %s", payload.SessionID)
		return nil
	}

	workflowID := "interview-" + payload.SessionID
	err := c.temporalClient.SignalWorkflow(ctx, workflowID, "", "media_ready", map[string]interface{}{
		"revision": payload.Revision,
	})
	if err != nil {
		return fmt.Errorf("signal media_ready for session %s: %w", payload.SessionID, err)
	}

	log.Printf("media_ready signal sent for session %s (revision=%d)", payload.SessionID, payload.Revision)
	return nil
}

// OfflineReadyPayload is the payload for stt.offline.ready events.
type OfflineReadyPayload struct {
	SessionID string `json:"sessionId"`
}

// handleSTTOfflineReady signals the InterviewWorkflow that offline STT write-back is done.
func (c *Consumer) handleSTTOfflineReady(ctx context.Context, msg kafkago.Message) error {
	var payload OfflineReadyPayload
	if err := json.Unmarshal(msg.Value, &payload); err != nil {
		var envelope struct {
			Payload OfflineReadyPayload `json:"payload"`
		}
		if err2 := json.Unmarshal(msg.Value, &envelope); err2 != nil {
			return permanent(fmt.Errorf("failed to unmarshal stt.offline.ready: %w", err))
		}
		payload = envelope.Payload
	}
	if payload.SessionID == "" {
		// Accept snake_case producers.
		var raw map[string]interface{}
		if err := json.Unmarshal(msg.Value, &raw); err == nil {
			if v, ok := raw["session_id"].(string); ok {
				payload.SessionID = v
			}
			if payload.SessionID == "" {
				if inner, ok := raw["payload"].(map[string]interface{}); ok {
					if v, ok := inner["sessionId"].(string); ok {
						payload.SessionID = v
					} else if v, ok := inner["session_id"].(string); ok {
						payload.SessionID = v
					}
				}
			}
		}
	}
	if payload.SessionID == "" {
		return permanent(fmt.Errorf("stt.offline.ready missing sessionId"))
	}
	if c.temporalClient == nil {
		log.Printf("Temporal unavailable, cannot signal stt_offline_ready for session %s", payload.SessionID)
		return nil
	}
	workflowID := "interview-" + payload.SessionID
	err := c.temporalClient.SignalWorkflow(ctx, workflowID, "", "stt_offline_ready", map[string]interface{}{
		"sessionId": payload.SessionID,
	})
	if err != nil {
		return fmt.Errorf("signal stt_offline_ready for session %s: %w", payload.SessionID, err)
	}
	log.Printf("stt_offline_ready signal sent for session %s", payload.SessionID)
	return nil
}

// --- Event Payload Types ---

// SessionCreatedPayload represents the payload of a session.created Kafka event.
type SessionCreatedPayload struct {
	SessionID          string `json:"sessionId"`
	UserID             string `json:"userId"`
	JDID               string `json:"jdId"`
	CVID               string `json:"cvId"`
	LanguagePreference string `json:"languagePreference"`
}

// CVProcessedPayload represents the payload of a cv.processed Kafka event.
type CVProcessedPayload struct {
	UserID         string                 `json:"userId"`
	FileID         string                 `json:"fileId"`
	StructuredData map[string]interface{} `json:"structuredData"`
}

// JDAnalyzedPayload represents the payload of a job_description.analyzed Kafka event.
type JDAnalyzedPayload struct {
	JDID         string   `json:"jdId"`
	Competencies []string `json:"competencies"`
	Skills       []string `json:"skills"`
}

// UserProfileChangedPayload represents the payload of a user.profile.changed Kafka event.
type UserProfileChangedPayload struct {
	UserID    string            `json:"userId"`
	Fields    map[string]string `json:"fields"`
	Timestamp string            `json:"timestamp"`
}

// --- Helper Functions ---

// DefaultWorkflowStarter is the default implementation that starts an InterviewWorkflow
// via the Temporal client. It creates the workflow with a deterministic ID based on the
// session ID and routes it to the interview task queue.
//
// Callers that can resolve MaxQuestions (e.g. from questions_snapshot) should wrap this
// or pass a custom WorkflowStarter — this default leaves MaxQuestions unset so the
// workflow applies DefaultMaxQuestions.
func DefaultWorkflowStarter(ctx context.Context, temporalClient client.Client, payload SessionCreatedPayload) error {
	workflowOptions := client.StartWorkflowOptions{
		ID:                    fmt.Sprintf("interview-%s", payload.SessionID),
		TaskQueue:             worker.InterviewTaskQueue,
		WorkflowIDReusePolicy: enumspb.WORKFLOW_ID_REUSE_POLICY_REJECT_DUPLICATE,
	}

	// Use a typed-shaped map so optional numeric fields (maxQuestions) deserialize
	// correctly on the worker. Keep MaxQuestions omitted here to avoid an import
	// cycle with the workflow package; main wires a starter that sets it.
	input := map[string]interface{}{
		"sessionId":          payload.SessionID,
		"userId":             payload.UserID,
		"jdId":               payload.JDID,
		"cvId":               payload.CVID,
		"languagePreference": payload.LanguagePreference,
		"hasCv":              payload.CVID != "",
	}

	_, err := temporalClient.ExecuteWorkflow(ctx, workflowOptions, "InterviewWorkflow", input)
	return err
}

// extractEventID retrieves the event_id from Kafka message headers.
func extractEventID(headers []kafkago.Header) string {
	for _, h := range headers {
		if h.Key == "event_id" {
			return string(h.Value)
		}
	}
	return ""
}

// extractSessionID attempts to get the sessionId from the message value for tracing.
func extractSessionID(msg kafkago.Message) string {
	var partial struct {
		SessionID string `json:"sessionId"`
	}
	if err := json.Unmarshal(msg.Value, &partial); err == nil && partial.SessionID != "" {
		return partial.SessionID
	}
	return ""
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
