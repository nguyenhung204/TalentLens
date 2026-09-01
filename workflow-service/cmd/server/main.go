package main

import (
	"context"
	"log"
	"net"
	"os"
	"os/signal"
	"syscall"

	"go.opentelemetry.io/contrib/instrumentation/google.golang.org/grpc/otelgrpc"
	enumspb "go.temporal.io/api/enums/v1"
	"go.temporal.io/sdk/client"
	"google.golang.org/grpc"
	"google.golang.org/grpc/health"
	healthpb "google.golang.org/grpc/health/grpc_health_v1"
	"google.golang.org/grpc/reflection"

	pb "github.com/ai-interview/generated"
	"github.com/ai-interview/workflow-service/internal/analytics"
	grpcserver "github.com/ai-interview/workflow-service/internal/grpc"
	kafkaconsumer "github.com/ai-interview/workflow-service/internal/kafka"
	"github.com/ai-interview/workflow-service/internal/tracing"
	"github.com/ai-interview/workflow-service/internal/worker"
	bgworkflow "github.com/ai-interview/workflow-service/internal/workflow"
)

func main() {
	ctx := context.Background()

	// Initialize OpenTelemetry tracing
	shutdownTracer, err := tracing.InitTracer(ctx)
	if err != nil {
		log.Fatalf("failed to initialize tracer: %v", err)
	}
	defer func() {
		if err := shutdownTracer(ctx); err != nil {
			log.Printf("error shutting down tracer: %v", err)
		}
	}()

	// Initialize Temporal worker pool
	workerCfg := worker.DefaultPoolConfig()
	workerPool, err := worker.NewPool(ctx, workerCfg)
	if err != nil {
		log.Printf("WARNING: failed to initialize Temporal worker pool: %v (service will run without workflow execution)", err)
		// Don't fatal - the gRPC server can still serve health checks and
		// be ready for when Temporal becomes available.
	} else {
		// Register interview workflows and activities on the interview-workflows queue.
		workerPool.RegisterInterviewWorkflows(bgworkflow.InterviewWorkflow)

		interviewActivities, iaErr := bgworkflow.NewInterviewActivities()
		if iaErr != nil {
			log.Printf("WARNING: failed to create interview activities: %v (workflow will not have AI Service access)", iaErr)
		} else {
			workerPool.RegisterInterviewActivities(interviewActivities)
		}

		// Register background workflows and activities on the background-tasks queue.
		// These are triggered by the NestJS Temporal Client (TemporalClientModule).
		bgActivities := bgworkflow.NewBackgroundActivities()
		workerPool.RegisterBackgroundWorkflows(
			bgworkflow.EmailNotificationWorkflow,
			bgworkflow.AuditLogWorkflow,
		)
		workerPool.RegisterBackgroundActivities(bgActivities)

		if err := workerPool.Start(); err != nil {
			log.Printf("WARNING: failed to start Temporal workers: %v", err)
		} else {
			defer workerPool.Stop()
		}
	}

	// Initialize Kafka consumer for session lifecycle events and read model updates
	kafkaCfg := kafkaconsumer.DefaultConsumerConfig()
	readModel := kafkaconsumer.NewReadModel()

	var kafkaConsumer *kafkaconsumer.Consumer
	if workerPool != nil {
		// Resolve MaxQuestions from invite/campaign bank so Kafka-started
		// workflows do not ignore HR-selected question counts (default 5).
		starter := func(ctx context.Context, tc client.Client, payload kafkaconsumer.SessionCreatedPayload) error {
			maxQuestions := 0
			if n, err := bgworkflow.CountPrescribedQuestions(ctx, payload.SessionID); err == nil && n > 0 {
				maxQuestions = n
			}
			_, err := tc.ExecuteWorkflow(ctx, client.StartWorkflowOptions{
				ID:                    "interview-" + payload.SessionID,
				TaskQueue:             worker.InterviewTaskQueue,
				WorkflowIDReusePolicy: enumspb.WORKFLOW_ID_REUSE_POLICY_REJECT_DUPLICATE,
			}, "InterviewWorkflow", bgworkflow.WorkflowInput{
				SessionID:          payload.SessionID,
				UserID:             payload.UserID,
				JDID:               payload.JDID,
				CVID:               payload.CVID,
				LanguagePreference: payload.LanguagePreference,
				HasCV:              payload.CVID != "",
				MaxQuestions:       maxQuestions,
			})
			return err
		}
		kafkaConsumer = kafkaconsumer.NewConsumer(kafkaCfg, workerPool.Client(), readModel, starter)
	} else {
		// Do not consume session.created without Temporal. Leaving that topic out
		// preserves its offset for a healthy Workflow Service instance to perform
		// the durable workflow start later.
		filteredTopics := make([]string, 0, len(kafkaCfg.Topics)-1)
		for _, topic := range kafkaCfg.Topics {
			if topic != kafkaconsumer.TopicSessionCreated {
				filteredTopics = append(filteredTopics, topic)
			}
		}
		kafkaCfg.Topics = filteredTopics
		kafkaConsumer = kafkaconsumer.NewConsumer(kafkaCfg, nil, readModel, nil)
	}
	kafkaConsumer.Start(ctx)
	defer kafkaConsumer.Stop()

	// Set up gRPC server
	port := os.Getenv("GRPC_PORT")
	if port == "" {
		port = "50052"
	}

	lis, err := net.Listen("tcp", ":"+port)
	if err != nil {
		log.Fatalf("failed to listen: %v", err)
	}

	// Create gRPC server with OpenTelemetry interceptors for automatic
	// trace context extraction from incoming requests
	server := grpc.NewServer(
		grpc.StatsHandler(otelgrpc.NewServerHandler()),
	)

	// Register WorkflowService gRPC servicer
	// Pass the Temporal client if available so RPCs can delegate to real workflows.
	analyticsAgg := analytics.NewAggregator()
	var temporalClientForServicer client.Client
	if workerPool != nil {
		temporalClientForServicer = workerPool.Client()
	}
	servicer := grpcserver.NewWorkflowServicer(analyticsAgg, temporalClientForServicer)
	pb.RegisterWorkflowServiceServer(server, servicer)

	// Register health check service
	healthServer := health.NewServer()
	healthpb.RegisterHealthServer(server, healthServer)
	healthServer.SetServingStatus("", healthpb.HealthCheckResponse_SERVING)
	healthServer.SetServingStatus("workflow_service", healthpb.HealthCheckResponse_SERVING)

	// Register reflection for debugging
	reflection.Register(server)

	// Start recovery monitor to detect Temporal server unavailability (Requirement 10.9).
	// When the Temporal server becomes unreachable, workflows cannot persist checkpoints
	// (event history writes fail). The monitor logs CRITICAL errors and updates health status.
	var recoveryMonitor *worker.RecoveryMonitor
	if workerPool != nil {
		recoveryMonitorCfg := worker.DefaultRecoveryMonitorConfig()
		recoveryMonitorCfg.OnStatusChange = func(oldStatus, newStatus worker.RecoveryStatus) {
			log.Printf("Temporal recovery status changed: %s → %s", oldStatus, newStatus)
			switch newStatus {
			case worker.RecoveryStatusCritical:
				// Requirement 10.9: halt workflow acceptance, mark as NOT_SERVING
				healthServer.SetServingStatus("temporal", healthpb.HealthCheckResponse_NOT_SERVING)
			case worker.RecoveryStatusDegraded:
				healthServer.SetServingStatus("temporal", healthpb.HealthCheckResponse_NOT_SERVING)
			case worker.RecoveryStatusHealthy:
				healthServer.SetServingStatus("temporal", healthpb.HealthCheckResponse_SERVING)
			}
		}
		recoveryMonitor = worker.NewRecoveryMonitor(workerPool.Client(), recoveryMonitorCfg)
		recoveryMonitor.Start()
		healthServer.SetServingStatus("temporal", healthpb.HealthCheckResponse_SERVING)
	}

	// Graceful shutdown with signal handling.
	// On SIGINT/SIGTERM:
	// 1. Mark health as NOT_SERVING (stop receiving new traffic from k8s)
	// 2. Stop recovery monitor
	// 3. GracefulStop gRPC server (waits for in-flight RPCs to complete)
	// 4. Worker pool Stop() is deferred — it waits for in-flight activities to finish
	//    before closing, ensuring Temporal can record final activity results.
	go func() {
		sigCh := make(chan os.Signal, 1)
		signal.Notify(sigCh, syscall.SIGINT, syscall.SIGTERM)
		sig := <-sigCh
		log.Printf("Received signal %v, shutting down Workflow Service gracefully...", sig)

		// Mark health as NOT_SERVING before stopping (drain period)
		healthServer.SetServingStatus("", healthpb.HealthCheckResponse_NOT_SERVING)
		healthServer.SetServingStatus("workflow_service", healthpb.HealthCheckResponse_NOT_SERVING)
		healthServer.SetServingStatus("temporal", healthpb.HealthCheckResponse_NOT_SERVING)

		// Stop the recovery monitor
		if recoveryMonitor != nil {
			recoveryMonitor.Stop()
		}

		// GracefulStop waits for existing RPCs to complete, then stops accepting new ones.
		// The deferred workerPool.Stop() will then gracefully shut down Temporal workers,
		// allowing in-flight activities to complete before disconnecting from the server.
		server.GracefulStop()
	}()

	log.Printf("Workflow Service gRPC server started on port %s", port)
	if err := server.Serve(lis); err != nil {
		log.Fatalf("failed to serve: %v", err)
	}
}
