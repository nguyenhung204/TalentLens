package worker

import (
	"context"
	"fmt"
	"log"
	"os"
	"strconv"
	"strings"
	"time"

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

	// DefaultWorkerStopTimeout is how long Stop() waits for in-flight
	// activities (e.g. a Kafka emit or a live-turn AI call) to finish before
	// the worker exits. The SDK default is 0: activities are cancelled at once
	// on deploy and must be retried from scratch after a heartbeat/StartToClose
	// timeout, stalling live interviews.
	DefaultWorkerStopTimeout = 30 * time.Second

	// DefaultDialTimeout bounds how long NewPool keeps retrying the initial
	// Temporal connection (TEMPORAL_DIAL_TIMEOUT overrides; "0" = forever).
	DefaultDialTimeout = 5 * time.Minute

	dialInitialBackoff = 1 * time.Second
	dialMaxBackoff     = 15 * time.Second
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

	// WorkerStopTimeout is the graceful drain window for in-flight activities (default: 30s).
	WorkerStopTimeout time.Duration

	// DialTimeout bounds initial connection retries; 0 retries forever (default: 5m).
	DialTimeout time.Duration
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

	dialTimeout := DefaultDialTimeout
	if raw := os.Getenv("TEMPORAL_DIAL_TIMEOUT"); raw != "" {
		if d, err := time.ParseDuration(raw); err == nil && d >= 0 {
			dialTimeout = d
		} else {
			log.Printf("invalid TEMPORAL_DIAL_TIMEOUT=%q; using default %s", raw, DefaultDialTimeout)
		}
	}

	return PoolConfig{
		WorkerStopTimeout:                DefaultWorkerStopTimeout,
		DialTimeout:                      dialTimeout,
		TemporalHost:                     host,
		Namespace:                        namespace,
		MaxConcurrentWorkflowExecutions:  DefaultMaxConcurrentWorkflowExecutions,
		MaxConcurrentActivityExecutions:  envPositiveInt("TEMPORAL_MAX_CONCURRENT_ACTIVITIES", DefaultMaxConcurrentActivityExecutions),
		MaxConcurrentWorkflowTaskPollers: envPositiveInt("TEMPORAL_WORKFLOW_POLLERS", DefaultMaxConcurrentWorkflowTaskPollers),
		MaxConcurrentActivityTaskPollers: envPositiveInt("TEMPORAL_ACTIVITY_POLLERS", DefaultMaxConcurrentActivityTaskPollers),
	}
}

// envPositiveInt reads a positive integer knob; unset or invalid keeps the
// default so a deployment without the variable behaves exactly as before.
// Small-host profiles (docker-compose.student30.yml) lower these to cap
// goroutines/memory on a 16 GB machine.
func envPositiveInt(name string, def int) int {
	raw := strings.TrimSpace(os.Getenv(name))
	if raw == "" {
		return def
	}
	v, err := strconv.Atoi(raw)
	if err != nil || v <= 0 {
		log.Printf("invalid %s=%q; using default %d", name, raw, def)
		return def
	}
	return v
}

// NewPool creates a new worker Pool connected to the Temporal server.
// It initializes workers for both the interview and background task queues.
func NewPool(ctx context.Context, cfg PoolConfig) (*Pool, error) {
	c, err := dialWithRetry(ctx, cfg)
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
		WorkerStopTimeout:                      cfg.WorkerStopTimeout,
	})
	pool.workers = append(pool.workers, interviewWorker)

	// Create background tasks worker (email notifications, audit logging).
	// Lower concurrency since these are less time-sensitive.
	backgroundWorker := worker.New(c, BackgroundTaskQueue, worker.Options{
		MaxConcurrentWorkflowTaskExecutionSize: 200,
		MaxConcurrentActivityExecutionSize:     100,
		MaxConcurrentWorkflowTaskPollers:       4,
		MaxConcurrentActivityTaskPollers:       4,
		WorkerStopTimeout:                      cfg.WorkerStopTimeout,
	})
	pool.workers = append(pool.workers, backgroundWorker)

	log.Printf("Temporal worker pool created: interview-workflows (workflows=%d activities=%d pollers wf=%d act=%d), background-tasks (concurrency=200)",
		cfg.MaxConcurrentWorkflowExecutions, cfg.MaxConcurrentActivityExecutions,
		cfg.MaxConcurrentWorkflowTaskPollers, cfg.MaxConcurrentActivityTaskPollers)

	return pool, nil
}

// dialWithRetry connects to Temporal, retrying with capped exponential backoff.
// In docker-compose the service only waits for Temporal to *start*, so the
// frontend is often not accepting connections yet on the first dial; giving up
// immediately used to leave the process permanently degraded.
func dialWithRetry(ctx context.Context, cfg PoolConfig) (client.Client, error) {
	var deadline time.Time
	if cfg.DialTimeout > 0 {
		deadline = time.Now().Add(cfg.DialTimeout)
	}
	backoff := dialInitialBackoff
	for attempt := 1; ; attempt++ {
		c, err := client.Dial(client.Options{
			HostPort:  cfg.TemporalHost,
			Namespace: cfg.Namespace,
		})
		if err == nil {
			if attempt > 1 {
				log.Printf("Connected to Temporal at %s after %d attempts", cfg.TemporalHost, attempt)
			}
			return c, nil
		}
		if !deadline.IsZero() && time.Now().Add(backoff).After(deadline) {
			return nil, fmt.Errorf("gave up after %d attempts: %w", attempt, err)
		}
		log.Printf("Temporal at %s not reachable (attempt %d): %v; retrying in %s",
			cfg.TemporalHost, attempt, err, backoff)
		select {
		case <-ctx.Done():
			return nil, ctx.Err()
		case <-time.After(backoff):
		}
		backoff *= 2
		if backoff > dialMaxBackoff {
			backoff = dialMaxBackoff
		}
	}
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
