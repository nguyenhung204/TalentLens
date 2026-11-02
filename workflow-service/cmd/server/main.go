package main

import (
	"context"
	"github.com/ai-interview/workflow-service/internal/dbconfig"
	"log"
	"net"
	"os"
	"os/signal"
	"syscall"

	"go.opentelemetry.io/contrib/instrumentation/google.golang.org/grpc/otelgrpc"
	"go.temporal.io/sdk/client"
	"google.golang.org/grpc"
	"google.golang.org/grpc/health"
	healthpb "google.golang.org/grpc/health/grpc_health_v1"
	"google.golang.org/grpc/reflection"

	pb "github.com/ai-interview/generated"
	"github.com/ai-interview/workflow-service/internal/analytics"
	grpcserver "github.com/ai-interview/workflow-service/internal/grpc"
	kafkaconsumer "github.com/ai-interview/workflow-service/internal/kafka"
	"github.com/ai-interview/workflow-service/internal/repository"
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

	// Initialize Temporal worker pool. NewPool retries the dial with backoff
	// (TEMPORAL_DIAL_TIMEOUT, default 5m). If Temporal is still unreachable we
	// exit non-zero: nothing re-initialises workers, the Kafka consumer or the
	// servicer later, so running on would only report NOT_SERVING forever. A
	// clean exit lets the orchestrator's restart policy recover the service.
	// Wire the Postgres repository (lazy pool) used by activities, hydration
	// and the audit log. Must happen before the activities are constructed.
	bgworkflow.SetDefaultStore(repository.NewPostgres())

	workerCfg := worker.DefaultPoolConfig()
	workerPool, err := worker.NewPool(ctx, workerCfg)
	workerReady := false
	if err != nil {
		log.Fatalf("FATAL: failed to initialize Temporal worker pool: %v", err)
	} else {
		var interviewActivities *bgworkflow.InterviewActivities
		defer func() {
			if interviewActivities != nil {
				if closeErr := interviewActivities.Close(); closeErr != nil {
					log.Printf("error closing interview activities: %v", closeErr)
				}
			}
			workerPool.Stop()
		}()

		// Register interview workflows and activities on the interview-workflows queue.
		workerPool.RegisterInterviewWorkflows(bgworkflow.InterviewWorkflow)

		var iaErr error
		interviewActivities, iaErr = bgworkflow.NewInterviewActivities()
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
		} else if iaErr == nil {
			workerReady = true
		} else {
			log.Printf("WARNING: interview worker is not ready because activities were not initialized")
		}
	}

	// The Kafka consumer only turns closeout events into workflow signals, so
	// it starts only with a ready worker. Otherwise the messages stay
	// uncommitted on the topic for a healthy instance instead of being
	// consumed with nowhere to deliver them.
	if workerReady {
		kafkaConsumer := kafkaconsumer.NewConsumer(kafkaconsumer.DefaultConsumerConfig(), workerPool.Client())
		kafkaConsumer.Start(ctx)
		defer kafkaConsumer.Stop()
	} else {
		log.Printf("WARNING: Kafka consumer not started because the interview worker is not ready")
	}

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
	databaseURL := dbconfig.DSN()
	var analyticsStore analytics.SessionStatsStore
	if repo, dbErr := repository.OpenAnalytics(databaseURL); dbErr == nil {
		analyticsStore = repo
		defer repo.Close()
	} else {
		log.Printf("WARNING: analytics database unavailable; GetAnalytics will return UNAVAILABLE: %v", dbErr)
	}
	analyticsAgg := analytics.NewAggregator(analyticsStore)
	var temporalClientForServicer client.Client
	if workerReady {
		temporalClientForServicer = workerPool.Client()
	}
	servicer := grpcserver.NewWorkflowServicer(analyticsAgg, temporalClientForServicer)
	pb.RegisterWorkflowServiceServer(server, servicer)

	// Register health check service
	healthServer := health.NewServer()
	healthpb.RegisterHealthServer(server, healthServer)
	workflowHealth := healthpb.HealthCheckResponse_NOT_SERVING
	if workerReady {
		workflowHealth = healthpb.HealthCheckResponse_SERVING
	}
	healthServer.SetServingStatus("", workflowHealth)
	healthServer.SetServingStatus("workflow_service", workflowHealth)

	if env := os.Getenv("APP_ENV"); env == "development" || env == "dev" || env == "test" {
		reflection.Register(server)
	}

	// Start recovery monitor to detect Temporal server unavailability (Requirement 10.9).
	// When the Temporal server becomes unreachable, workflows cannot persist checkpoints
	// (event history writes fail). The monitor logs CRITICAL errors and updates health status.
	var recoveryMonitor *worker.RecoveryMonitor
	if workerReady {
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
