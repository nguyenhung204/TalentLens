package tracing

import (
	"context"
	"fmt"
	"log"
	"os"
	"strings"
	"time"

	"go.opentelemetry.io/otel"
	"go.opentelemetry.io/otel/attribute"
	"go.opentelemetry.io/otel/exporters/otlp/otlptrace/otlptracegrpc"
	"go.opentelemetry.io/otel/propagation"
	"go.opentelemetry.io/otel/sdk/resource"
	sdktrace "go.opentelemetry.io/otel/sdk/trace"
	semconv "go.opentelemetry.io/otel/semconv/v1.24.0"
	"go.opentelemetry.io/otel/trace"
	"google.golang.org/grpc"
	"google.golang.org/grpc/credentials/insecure"
	"google.golang.org/grpc/metadata"
)

const (
	serviceName    = "workflow-service"
	serviceVersion = "1.0.0"
)

// InitTracer initializes the OpenTelemetry TracerProvider with an OTLP gRPC exporter
// pointing to the OTel Collector. It returns a shutdown function that should be called
// on application exit to flush remaining spans.
//
// If OTEL_EXPORTER_OTLP_ENDPOINT is unset, empty, "none", or "disabled", tracing is
// disabled: spans become no-ops and nothing is exported.
func InitTracer(ctx context.Context) (func(context.Context) error, error) {
	collectorEndpoint := strings.TrimSpace(os.Getenv("OTEL_EXPORTER_OTLP_ENDPOINT"))
	switch strings.ToLower(collectorEndpoint) {
	case "", "none", "disabled":
		// Keep propagators so trace context still flows through, but don't export.
		otel.SetTextMapPropagator(propagation.NewCompositeTextMapPropagator(
			propagation.TraceContext{},
			propagation.Baggage{},
		))
		log.Printf("OpenTelemetry tracing disabled (OTEL_EXPORTER_OTLP_ENDPOINT not set)")
		return func(context.Context) error { return nil }, nil
	}

	// Create OTLP gRPC exporter
	conn, err := grpc.NewClient(collectorEndpoint,
		grpc.WithTransportCredentials(insecure.NewCredentials()),
	)
	if err != nil {
		return nil, fmt.Errorf("failed to create gRPC connection to collector: %w", err)
	}

	exporter, err := otlptracegrpc.New(ctx, otlptracegrpc.WithGRPCConn(conn))
	if err != nil {
		return nil, fmt.Errorf("failed to create OTLP trace exporter: %w", err)
	}

	// Define the resource (service identity)
	res, err := resource.New(ctx,
		resource.WithAttributes(
			semconv.ServiceNameKey.String(serviceName),
			semconv.ServiceVersionKey.String(serviceVersion),
		),
	)
	if err != nil {
		return nil, fmt.Errorf("failed to create resource: %w", err)
	}

	// Create TracerProvider with batch span processor
	tp := sdktrace.NewTracerProvider(
		sdktrace.WithBatcher(exporter,
			sdktrace.WithBatchTimeout(5*time.Second),
		),
		sdktrace.WithResource(res),
		sdktrace.WithSampler(sdktrace.AlwaysSample()),
	)

	// Set global TracerProvider and propagator
	otel.SetTracerProvider(tp)
	otel.SetTextMapPropagator(propagation.NewCompositeTextMapPropagator(
		propagation.TraceContext{},
		propagation.Baggage{},
	))

	log.Printf("OpenTelemetry tracing initialized, exporting to %s", collectorEndpoint)

	return tp.Shutdown, nil
}

// Tracer returns a named tracer for the workflow service.
func Tracer() trace.Tracer {
	return otel.Tracer(serviceName)
}

// StartSpanWithSessionID creates a new child span with the sessionId attribute attached.
func StartSpanWithSessionID(ctx context.Context, spanName string, sessionID string, opts ...trace.SpanStartOption) (context.Context, trace.Span) {
	ctx, span := Tracer().Start(ctx, spanName, opts...)
	if sessionID != "" {
		span.SetAttributes(attribute.String("sessionId", sessionID))
	}
	return ctx, span
}

// ExtractTraceContextFromGRPC extracts W3C Trace Context from incoming gRPC metadata
// and returns a context with the extracted span context.
func ExtractTraceContextFromGRPC(ctx context.Context) context.Context {
	md, ok := metadata.FromIncomingContext(ctx)
	if !ok {
		return ctx
	}
	propagator := otel.GetTextMapPropagator()
	return propagator.Extract(ctx, &metadataCarrier{md: md})
}

// InjectTraceContextToGRPC injects the current trace context into outgoing gRPC metadata.
func InjectTraceContextToGRPC(ctx context.Context) context.Context {
	md, ok := metadata.FromOutgoingContext(ctx)
	if !ok {
		md = metadata.MD{}
	}
	propagator := otel.GetTextMapPropagator()
	propagator.Inject(ctx, &metadataCarrier{md: md})
	return metadata.NewOutgoingContext(ctx, md)
}

// ExtractTraceContextFromKafka extracts W3C Trace Context from Kafka message headers.
func ExtractTraceContextFromKafka(ctx context.Context, headers map[string]string) context.Context {
	propagator := otel.GetTextMapPropagator()
	return propagator.Extract(ctx, propagation.MapCarrier(headers))
}

// metadataCarrier adapts gRPC metadata.MD to the TextMapCarrier interface.
type metadataCarrier struct {
	md metadata.MD
}

func (c *metadataCarrier) Get(key string) string {
	values := c.md.Get(key)
	if len(values) == 0 {
		return ""
	}
	return values[0]
}

func (c *metadataCarrier) Set(key, value string) {
	c.md.Set(key, value)
}

func (c *metadataCarrier) Keys() []string {
	keys := make([]string, 0, len(c.md))
	for k := range c.md {
		keys = append(keys, k)
	}
	return keys
}
