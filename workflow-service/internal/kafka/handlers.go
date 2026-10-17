package kafka

import (
	"context"
	"encoding/json"
	"fmt"
	"log"

	kafkago "github.com/segmentio/kafka-go"
)

// Temporal signal names on InterviewWorkflow. Duplicated from the workflow
// package on purpose: importing it here would create an import cycle
// (workflow -> kafka producer).
const (
	mediaReadySignalName   = "media_ready"
	offlineReadySignalName = "stt_offline_ready"
	interviewWorkflowIDFmt = "interview-%s"
)

// MediaReadyPayload is the payload for session.media_ready events.
type MediaReadyPayload struct {
	SessionID string `json:"sessionId"`
	Revision  int    `json:"revision"`
}

// OfflineReadyPayload is the payload for stt.offline.ready events.
type OfflineReadyPayload struct {
	SessionID string `json:"sessionId"`
}

// dispatch routes one message to its topic handler.
func (c *Consumer) dispatch(ctx context.Context, msg kafkago.Message) error {
	switch msg.Topic {
	case TopicSessionMediaReady:
		return c.handleSessionMediaReady(ctx, msg)
	case TopicSTTOfflineReady:
		return c.handleSTTOfflineReady(ctx, msg)
	default:
		log.Printf("Unknown topic: %s", msg.Topic)
		return nil
	}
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

	if err := c.signalInterview(ctx, payload.SessionID, mediaReadySignalName, map[string]interface{}{
		"revision": payload.Revision,
	}); err != nil {
		return err
	}
	log.Printf("media_ready signal sent for session %s (revision=%d)", payload.SessionID, payload.Revision)
	return nil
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
		payload.SessionID = snakeCaseSessionID(msg.Value)
	}
	if payload.SessionID == "" {
		return permanent(fmt.Errorf("stt.offline.ready missing sessionId"))
	}
	if err := c.signalInterview(ctx, payload.SessionID, offlineReadySignalName, map[string]interface{}{
		"sessionId": payload.SessionID,
	}); err != nil {
		return err
	}
	log.Printf("stt_offline_ready signal sent for session %s", payload.SessionID)
	return nil
}

// signalInterview delivers one signal to interview-{sessionID}. Without a
// Temporal client it fails retryably so the message is retried and then
// dead-lettered instead of being acknowledged with the signal dropped.
func (c *Consumer) signalInterview(ctx context.Context, sessionID, signalName string, arg interface{}) error {
	if c.temporalClient == nil {
		return fmt.Errorf("signal %s for session %s: %w", signalName, sessionID, errTemporalUnavailable)
	}
	workflowID := fmt.Sprintf(interviewWorkflowIDFmt, sessionID)
	if err := c.temporalClient.SignalWorkflow(ctx, workflowID, "", signalName, arg); err != nil {
		return fmt.Errorf("signal %s for session %s: %w", signalName, sessionID, err)
	}
	return nil
}

// snakeCaseSessionID accepts producers that use session_id at the top level
// or inside a payload envelope.
func snakeCaseSessionID(value []byte) string {
	var raw map[string]interface{}
	if err := json.Unmarshal(value, &raw); err != nil {
		return ""
	}
	if v, ok := raw["session_id"].(string); ok && v != "" {
		return v
	}
	inner, ok := raw["payload"].(map[string]interface{})
	if !ok {
		return ""
	}
	if v, ok := inner["sessionId"].(string); ok && v != "" {
		return v
	}
	if v, ok := inner["session_id"].(string); ok {
		return v
	}
	return ""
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
