package workflow

import (
	"fmt"
	"os"

	pb "github.com/ai-interview/generated"
	"github.com/ai-interview/workflow-service/internal/kafka"
	"github.com/ai-interview/workflow-service/internal/tracing"
	"google.golang.org/grpc"
)

const (
	// defaultAIServiceURL is the default address for the AI Service gRPC endpoint.
	defaultAIServiceURL = "ai-service:50051"
)

// InterviewActivities holds the dependencies for Temporal activity implementations
// that call the AI Service via gRPC for question generation, answer evaluation,
// and session summary generation. It also publishes workflow events to Kafka.
type InterviewActivities struct {
	aiClient      pb.AIServiceClient
	conn          *grpc.ClientConn
	kafkaProducer *kafka.Producer
	store         Store
}

// NewInterviewActivities creates InterviewActivities with a traced gRPC connection
// to the AI Service and a Kafka producer for publishing workflow events.
// The connection uses OpenTelemetry instrumentation for automatic
// trace context propagation via the tracing package.
func NewInterviewActivities() (*InterviewActivities, error) {
	aiServiceURL := os.Getenv("AI_SERVICE_URL")
	if aiServiceURL == "" {
		aiServiceURL = defaultAIServiceURL
	}

	conn, err := tracing.NewTracedGRPCConnection(aiServiceURL)
	if err != nil {
		return nil, fmt.Errorf("failed to create gRPC connection to AI Service at %s: %w", aiServiceURL, err)
	}

	client := pb.NewAIServiceClient(conn)

	// Initialize Kafka producer for workflow event publishing
	kafkaCfg := kafka.DefaultProducerConfig()
	producer := kafka.NewProducer(kafkaCfg)

	return &InterviewActivities{
		aiClient:      client,
		conn:          conn,
		kafkaProducer: producer,
		store:         defaultStore,
	}, nil
}

// NewInterviewActivitiesWithClient creates InterviewActivities with a provided
// AIServiceClient and optional Kafka producer. Useful for testing with mock clients.
func NewInterviewActivitiesWithClient(client pb.AIServiceClient, producer *kafka.Producer) *InterviewActivities {
	return &InterviewActivities{
		aiClient:      client,
		kafkaProducer: producer,
		store:         defaultStore,
	}
}

// Close closes the underlying gRPC connection and Kafka producer.
func (a *InterviewActivities) Close() error {
	var errs []error
	if a.conn != nil {
		if err := a.conn.Close(); err != nil {
			errs = append(errs, err)
		}
	}
	if a.kafkaProducer != nil {
		if err := a.kafkaProducer.Close(); err != nil {
			errs = append(errs, err)
		}
	}
	if len(errs) > 0 {
		return fmt.Errorf("close errors: %v", errs)
	}
	return nil
}
