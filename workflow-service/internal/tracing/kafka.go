package tracing

import (
	"context"

	"github.com/segmentio/kafka-go"
	"go.opentelemetry.io/otel"
	"go.opentelemetry.io/otel/attribute"
	"go.opentelemetry.io/otel/trace"
)

// kafkaHeaderCarrier adapts kafka.Header slices to the TextMapCarrier interface
// for trace context propagation.
type kafkaHeaderCarrier struct {
	headers *[]kafka.Header
}

func (c *kafkaHeaderCarrier) Get(key string) string {
	for _, h := range *c.headers {
		if h.Key == key {
			return string(h.Value)
		}
	}
	return ""
}

func (c *kafkaHeaderCarrier) Set(key, value string) {
	// Update existing header or append new one
	for i, h := range *c.headers {
		if h.Key == key {
			(*c.headers)[i].Value = []byte(value)
			return
		}
	}
	*c.headers = append(*c.headers, kafka.Header{Key: key, Value: []byte(value)})
}

func (c *kafkaHeaderCarrier) Keys() []string {
	keys := make([]string, len(*c.headers))
	for i, h := range *c.headers {
		keys[i] = h.Key
	}
	return keys
}

// ExtractTraceContextFromKafkaMessage extracts W3C Trace Context from Kafka message
// headers and returns a context enriched with the extracted span context.
func ExtractTraceContextFromKafkaMessage(ctx context.Context, msg kafka.Message) context.Context {
	headers := msg.Headers
	carrier := &kafkaHeaderCarrier{headers: &headers}
	propagator := otel.GetTextMapPropagator()
	return propagator.Extract(ctx, carrier)
}

// StartKafkaConsumerSpan creates a span for processing a Kafka message, extracting
// trace context from message headers for distributed trace continuity.
func StartKafkaConsumerSpan(ctx context.Context, msg kafka.Message, operationName string, sessionID string) (context.Context, trace.Span) {
	// Extract parent trace context from Kafka headers
	ctx = ExtractTraceContextFromKafkaMessage(ctx, msg)

	attrs := []attribute.KeyValue{
		attribute.String("messaging.system", "kafka"),
		attribute.String("messaging.operation", "receive"),
		attribute.String("messaging.destination.name", msg.Topic),
	}
	if sessionID != "" {
		attrs = append(attrs, attribute.String("sessionId", sessionID))
	}

	ctx, span := Tracer().Start(ctx, operationName,
		trace.WithSpanKind(trace.SpanKindConsumer),
		trace.WithAttributes(attrs...),
	)
	return ctx, span
}

// InjectTraceContextToKafkaHeaders injects the current trace context into Kafka
// message headers for propagation to downstream consumers.
func InjectTraceContextToKafkaHeaders(ctx context.Context, headers []kafka.Header) []kafka.Header {
	carrier := &kafkaHeaderCarrier{headers: &headers}
	propagator := otel.GetTextMapPropagator()
	propagator.Inject(ctx, carrier)
	return headers
}
