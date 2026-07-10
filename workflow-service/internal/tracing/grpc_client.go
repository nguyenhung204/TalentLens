package tracing

import (
	"go.opentelemetry.io/contrib/instrumentation/google.golang.org/grpc/otelgrpc"
	"google.golang.org/grpc"
	"google.golang.org/grpc/credentials/insecure"
)

// NewTracedGRPCConnection creates a gRPC client connection with OpenTelemetry
// instrumentation. This ensures that trace context is automatically injected
// into outgoing gRPC calls (e.g., calls to AI Service).
func NewTracedGRPCConnection(target string, opts ...grpc.DialOption) (*grpc.ClientConn, error) {
	defaultOpts := []grpc.DialOption{
		grpc.WithTransportCredentials(insecure.NewCredentials()),
		grpc.WithStatsHandler(otelgrpc.NewClientHandler()),
	}
	allOpts := append(defaultOpts, opts...)
	return grpc.NewClient(target, allOpts...)
}
