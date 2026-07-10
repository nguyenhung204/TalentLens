package worker

import (
	"context"
	"fmt"
	"log"
	"os"

	"go.temporal.io/sdk/client"
	"go.temporal.io/sdk/worker"
)

const (
	// InterviewTaskQueue is the primary task queue for interview workflow executions.
	InterviewTaskQueue = "interview-workflows"

	// BackgroundTaskQueue is the task queue for background tasks (email, audit, etc.).
	BackgroundTaskQueue = "background-tasks"

	// DefaultMaxConcurrentWorkflowExecutions controls how many workflow task
	// pollers run concurrently per worker. Combined with multiple worker instances,
	// this supports 5000+ concurrent workflow executions.
	DefaultMaxConcurrentWorkflowExecutions = 1000

	// DefaultMaxConcurrentActivityExecutions controls how many activity tasks
	// run concurrently per worker.
	DefaultMaxConcurrentActivityExecutions = 500

	// DefaultMaxConcurrentWorkflowTaskPollers controls the number of goroutines
	// polling for workflow tasks.
	DefaultMaxConcurrentWorkflowTaskPollers = 16

	// DefaultMaxConcurrentActivityTaskPollers controls the number of goroutines
	// polling for activity tasks.
	DefaultMaxConcurrentActivityTaskPollers = 16
)

// Pool manages multiple Temporal workers across task queues.
// It is configured to support 5000+ concurrent workflow executions
// through task queue partitioning and tuned concurrency settings.
type Pool struct {
	client  client.Client
	workers []worker.Worker
}

// PoolConfig holds configuration for the worker pool.
type PoolConfig struct {
	// TemporalHost is the Temporal server host:port (default: "temporal:7233").
	TemporalHost string

	// Namespace is the Temporal namespace (default: "default").
	Namespace string

	// MaxConcurrentWorkflowExecutions per worker (default: 1000).
	MaxConcurrentWorkflowExecutions int

	// MaxConcurrentActivityExecutions per worker (default: 500).
	MaxConcurrentActivityExecutions int

	// MaxConcurrentWorkflowTaskPollers per worker (default: 16).
	MaxConcurrentWorkflowTaskPollers int

	// MaxConcurrentActivityTaskPollers per worker (default: 16).
	MaxConcurrentActivityTaskPollers int
}

// DefaultPoolConfig returns a PoolConfig with sensible defaults for high-concurrency
// workloads (5000+ concurrent workflow executions).
func DefaultPoolConfig() PoolConfig {
	host := os.Getenv("TEMPORAL_HOST")
	if host == "" {
		host = "temporal:7233"
	}

	namespace := os.Getenv("TEMPORAL_NAMESPACE")
	if namespace == "" {
		namespace = "default"
	}

	return PoolConfig{
		TemporalHost:                    host,
		Namespace:                       namespace,
		MaxConcurrentWorkflowExecutions: DefaultMaxConcurrentWorkflowExecutions,
		MaxConcurrentActivityExecutions: DefaultMaxConcurrentActivityExecutions,
		MaxConcurrentWorkflowTaskPollers: DefaultMaxConcurrentWorkflowTaskPollers,
		MaxConcurrentActivityTaskPollers: DefaultMaxConcurrentActivityTaskPollers,
	}
}

// NewPool creates a new worker Pool connected to the Temporal server.
// It initializes workers for both the interview and background task queues.
func NewPool(ctx context.Context, cfg PoolConfig) (*Pool, error) {
	c, err := client.Dial(client.Options{
		HostPort:  cfg.TemporalHost,
		Namespace: cfg.Namespace,
	})
	if err != nil {
		return nil, fmt.Errorf("failed to connect to Temporal server at %s: %w", cfg.TemporalHost, err)
	}

	pool := &Pool{
		client:  c,
		workers: make([]worker.Worker, 0, 2),
	}

	// Create interview workflow worker with high concurrency settings.
	// With MaxConcurrentWorkflowTaskExecutionSize = 1000 per worker instance,
	// deploying 5+ pods achieves 5000+ concurrent workflow executions.
	interviewWorker := worker.New(c, InterviewTaskQueue, worker.Options{
		MaxConcurrentWorkflowTaskExecutionSize: cfg.MaxConcurrentWorkflowExecutions,
		MaxConcurrentActivityExecutionSize:     cfg.MaxConcurrentActivityExecutions,
		MaxConcurrentWorkflowTaskPollers:       cfg.MaxConcurrentWorkflowTaskPollers,
		MaxConcurrentActivityTaskPollers:       cfg.MaxConcurrentActivityTaskPollers,
	})
	pool.workers = append(pool.workers, interviewWorker)

	// Create background tasks worker (email notifications, audit logging).
	// Lower concurrency since these are less time-sensitive.
	backgroundWorker := worker.New(c, BackgroundTaskQueue, worker.Options{
		MaxConcurrentWorkflowTaskExecutionSize: 200,
		MaxConcurrentActivityExecutionSize:     100,
		MaxConcurrentWorkflowTaskPollers:       4,
		MaxConcurrentActivityTaskPollers:       4,
	})
	pool.workers = append(pool.workers, backgroundWorker)

	log.Printf("Temporal worker pool created: interview-workflows (concurrency=%d), background-tasks (concurrency=200)",
		cfg.MaxConcurrentWorkflowExecutions)

	return pool, nil
}

// RegisterWorkflows registers workflow functions with all workers in the pool.
// Call this after creating the pool and before Start().
func (p *Pool) RegisterWorkflows(workflows ...interface{}) {
	for _, w := range p.workers {
		for _, wf := range workflows {
			w.RegisterWorkflow(wf)
		}
	}
}

// RegisterActivities registers activity functions with all workers in the pool.
// Call this after creating the pool and before Start().
func (p *Pool) RegisterActivities(activities ...interface{}) {
	for _, w := range p.workers {
		for _, a := range activities {
			w.RegisterActivity(a)
		}
	}
}

// RegisterInterviewWorkflows registers workflows only on the interview task queue worker.
func (p *Pool) RegisterInterviewWorkflows(workflows ...interface{}) {
	if len(p.workers) > 0 {
		for _, wf := range workflows {
			p.workers[0].RegisterWorkflow(wf)
		}
	}
}

// RegisterInterviewActivities registers activities only on the interview task queue worker.
func (p *Pool) RegisterInterviewActivities(activities ...interface{}) {
	if len(p.workers) > 0 {
		for _, a := range activities {
			p.workers[0].RegisterActivity(a)
		}
	}
}

// RegisterBackgroundWorkflows registers workflows only on the background task queue worker.
func (p *Pool) RegisterBackgroundWorkflows(workflows ...interface{}) {
	if len(p.workers) > 1 {
		for _, wf := range workflows {
			p.workers[1].RegisterWorkflow(wf)
		}
	}
}

// RegisterBackgroundActivities registers activities only on the background task queue worker.
func (p *Pool) RegisterBackgroundActivities(activities ...interface{}) {
	if len(p.workers) > 1 {
		for _, a := range activities {
			p.workers[1].RegisterActivity(a)
		}
	}
}

// Start begins polling for tasks on all workers in the pool.
// This is non-blocking; workers run in the background.
func (p *Pool) Start() error {
	for i, w := range p.workers {
		if err := w.Start(); err != nil {
			// Stop any already-started workers on failure
			for j := 0; j < i; j++ {
				p.workers[j].Stop()
			}
			return fmt.Errorf("failed to start worker %d: %w", i, err)
		}
	}
	log.Printf("Temporal worker pool started with %d workers", len(p.workers))
	return nil
}

// Stop gracefully shuts down all workers and closes the Temporal client.
func (p *Pool) Stop() {
	for _, w := range p.workers {
		w.Stop()
	}
	p.client.Close()
	log.Println("Temporal worker pool stopped")
}

// Client returns the underlying Temporal client for use by other components
// (e.g., to start workflows or signal them).
func (p *Pool) Client() client.Client {
	return p.client
}
