// Package repository is the only place in workflow-service that talks to
// Postgres: it owns the connection pool, the SQL text and the row scanning.
// Activities, hydration and analytics depend on small interfaces they declare
// themselves and receive an implementation from this package at wiring time.
package repository

import (
	"context"
	"database/sql"
	"log"
	"os"
	"strconv"
	"sync"
	"sync/atomic"
	"time"

	"github.com/ai-interview/workflow-service/internal/dbconfig"

	_ "github.com/lib/pq" // registers the "postgres" driver
)

// RetryInterval throttles reconnect attempts after a failed open/ping so an
// outage does not turn every activity into a slow ping. A var so tests without
// Postgres can pay the failed dial only once.
var RetryInterval = 10 * time.Second

const (
	// pingTimeout bounds the initial connectivity check.
	pingTimeout = 5 * time.Second

	defaultMaxOpenConns    = 50
	defaultMaxIdleConns    = 25
	defaultConnMaxLifetime = 30 * time.Minute
	defaultConnMaxIdleTime = 5 * time.Minute
)

// Postgres is the Postgres-backed store shared by every activity (hydration,
// interview_qa side effects, audit logs). The pool is opened lazily: the fast
// path is a lock-free load; mu only serialises (re)initialisation.
type Postgres struct {
	pool    atomic.Pointer[sql.DB]
	mu      sync.Mutex
	lastErr error
	lastTry time.Time
}

// NewPostgres returns a store that opens its pool on first use.
func NewPostgres() *Postgres { return &Postgres{} }

// Connect makes sure the shared pool is usable and returns the connect error
// otherwise. Unlike a sync.Once, a failed open/ping is not cached forever:
// after RetryInterval the next caller retries, so a worker that booted before
// Postgres was reachable recovers without a restart.
func (p *Postgres) Connect() error {
	_, err := p.db()
	return err
}

func (p *Postgres) db() (*sql.DB, error) {
	if db := p.pool.Load(); db != nil {
		return db, nil
	}
	p.mu.Lock()
	defer p.mu.Unlock()
	if db := p.pool.Load(); db != nil {
		return db, nil
	}
	if p.lastErr != nil && time.Since(p.lastTry) < RetryInterval {
		return nil, p.lastErr
	}
	p.lastTry = time.Now()

	db, err := sql.Open("postgres", dbconfig.DSN())
	if err != nil {
		p.lastErr = err
		return nil, err
	}
	db.SetMaxOpenConns(envInt("DB_MAX_OPEN_CONNS", defaultMaxOpenConns))
	db.SetMaxIdleConns(envInt("DB_MAX_IDLE_CONNS", defaultMaxIdleConns))
	db.SetConnMaxLifetime(envDuration("DB_CONN_MAX_LIFETIME", defaultConnMaxLifetime))
	db.SetConnMaxIdleTime(envDuration("DB_CONN_MAX_IDLE_TIME", defaultConnMaxIdleTime))

	ctx, cancel := context.WithTimeout(context.Background(), pingTimeout)
	defer cancel()
	if err := db.PingContext(ctx); err != nil {
		_ = db.Close()
		p.lastErr = err
		return nil, err
	}
	p.lastErr = nil
	p.pool.Store(db)
	return db, nil
}

func envInt(key string, fallback int) int {
	if v := os.Getenv(key); v != "" {
		if n, err := strconv.Atoi(v); err == nil && n > 0 {
			return n
		}
		log.Printf("invalid %s=%q; using default %d", key, v, fallback)
	}
	return fallback
}

func envDuration(key string, fallback time.Duration) time.Duration {
	if v := os.Getenv(key); v != "" {
		if d, err := time.ParseDuration(v); err == nil && d > 0 {
			return d
		}
		log.Printf("invalid %s=%q; using default %s", key, v, fallback)
	}
	return fallback
}
