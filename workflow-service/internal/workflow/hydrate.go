package workflow

import (
	"context"
	"database/sql"
	"encoding/json"
	"fmt"
	"log"
	"os"
	"strconv"
	"sync"
	"sync/atomic"
	"time"

	_ "github.com/lib/pq"
)

// hydrateDBRetryInterval throttles reconnect attempts after a failed
// open/ping so an outage does not turn every activity into a slow ping.
// A var so tests without Postgres can pay the failed dial only once.
var hydrateDBRetryInterval = 10 * time.Second

const (
	// hydrateDBPingTimeout bounds the initial connectivity check.
	hydrateDBPingTimeout = 5 * time.Second

	defaultDBMaxOpenConns    = 50
	defaultDBMaxIdleConns    = 25
	defaultDBConnMaxLifetime = 30 * time.Minute
	defaultDBConnMaxIdleTime = 5 * time.Minute
)

var (
	// hydrateDBPool is the process-wide Postgres pool shared by every activity
	// (hydration, interview_qa side effects, audit logs). The fast path is a
	// lock-free load; hydrateDBMu only serialises (re)initialisation.
	hydrateDBPool    atomic.Pointer[sql.DB]
	hydrateDBMu      sync.Mutex
	hydrateDBLastErr error
	hydrateDBLastTry time.Time
)

// getHydrateDB returns the shared Postgres pool, initialising it lazily.
// Unlike a sync.Once, a failed open/ping is not cached forever: after
// hydrateDBRetryInterval the next caller retries, so a worker that booted
// before Postgres was reachable recovers without a restart.
func getHydrateDB() (*sql.DB, error) {
	if db := hydrateDBPool.Load(); db != nil {
		return db, nil
	}
	hydrateDBMu.Lock()
	defer hydrateDBMu.Unlock()
	if db := hydrateDBPool.Load(); db != nil {
		return db, nil
	}
	if hydrateDBLastErr != nil && time.Since(hydrateDBLastTry) < hydrateDBRetryInterval {
		return nil, hydrateDBLastErr
	}
	hydrateDBLastTry = time.Now()

	db, err := sql.Open("postgres", hydrateDSN())
	if err != nil {
		hydrateDBLastErr = err
		return nil, err
	}
	db.SetMaxOpenConns(envInt("DB_MAX_OPEN_CONNS", defaultDBMaxOpenConns))
	db.SetMaxIdleConns(envInt("DB_MAX_IDLE_CONNS", defaultDBMaxIdleConns))
	db.SetConnMaxLifetime(envDuration("DB_CONN_MAX_LIFETIME", defaultDBConnMaxLifetime))
	db.SetConnMaxIdleTime(envDuration("DB_CONN_MAX_IDLE_TIME", defaultDBConnMaxIdleTime))

	ctx, cancel := context.WithTimeout(context.Background(), hydrateDBPingTimeout)
	defer cancel()
	if err := db.PingContext(ctx); err != nil {
		_ = db.Close()
		hydrateDBLastErr = err
		return nil, err
	}
	hydrateDBLastErr = nil
	hydrateDBPool.Store(db)
	return db, nil
}

// hydrateDSN builds the Postgres DSN from DATABASE_URL or DB_* variables.
func hydrateDSN() string {
	if dsn := os.Getenv("DATABASE_URL"); dsn != "" {
		return dsn
	}
	host := envOr("DB_HOST", "postgres")
	port := envOr("DB_PORT", "5432")
	user := envOr("DB_USER", "interview")
	pass := envOr("DB_PASSWORD", "interview_secret")
	name := envOr("DB_NAME", "interview_platform")
	return fmt.Sprintf("postgres://%s:%s@%s:%s/%s?sslmode=disable", user, pass, host, port, name)
}

// dbConfigured reports whether Postgres was explicitly configured. Callers
// whose DB write is optional (audit log) use it to stay log-only in local
// runs instead of failing against the "postgres" default host.
func dbConfigured() bool {
	return os.Getenv("DATABASE_URL") != "" || os.Getenv("DB_HOST") != ""
}

func envOr(key, fallback string) string {
	if v := os.Getenv(key); v != "" {
		return v
	}
	return fallback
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

// HydratedContext holds JD/CV text loaded from Postgres for AI calls.
type HydratedContext struct {
	JobDescriptionText string
	Competencies       []string
	CvDataJSON         string
	ExpectedAnswer     string
	QuestionText       string
	QuestionSource     string
}

// PrescribedBankIndex maps a workflow QuestionIndex to a 0-based campaign /
// invite questions_snapshot index.
//
// The interview workflow reserves QuestionIndex 0 for the greeting turn and
// starts real questions at 1. Prescribed questions are stored 0-based, so
// workflow index N (N >= 1) loads bank item N-1. Index 0 (greeting) has no
// prescribed question.
func PrescribedBankIndex(questionIndex int) (bankIndex int, ok bool) {
	if questionIndex <= 0 {
		return 0, false
	}
	return questionIndex - 1, true
}

// CountPrescribedQuestions returns how many HR/campaign questions are bound to
// the session (invite snapshot preferred, else live campaign_questions).
// Returns 0 when unknown / empty so callers can keep DefaultMaxQuestions.
func CountPrescribedQuestions(ctx context.Context, sessionID string) (int, error) {
	if sessionID == "" {
		return 0, nil
	}
	db, err := getHydrateDB()
	if err != nil {
		return 0, err
	}

	var snapshot []byte
	err = db.QueryRowContext(ctx, `
		SELECT COALESCE(i.questions_snapshot, '[]'::jsonb)
		FROM interview_sessions s
		JOIN invites i ON i.id = s.invite_id
		WHERE s.id = $1
	`, sessionID).Scan(&snapshot)
	if err == nil && len(snapshot) > 0 && string(snapshot) != "[]" && string(snapshot) != "null" {
		var items []json.RawMessage
		if json.Unmarshal(snapshot, &items) == nil && len(items) > 0 {
			return len(items), nil
		}
	}

	var count int
	err = db.QueryRowContext(ctx, `
		SELECT COUNT(*)::int
		FROM interview_sessions s
		JOIN campaign_questions cq ON cq.campaign_id = s.campaign_id
		WHERE s.id = $1
	`, sessionID).Scan(&count)
	if err != nil {
		if err == sql.ErrNoRows {
			return 0, nil
		}
		return 0, err
	}
	return count, nil
}

// HydrateSessionContext loads JD text, competencies, CV structured data, and
// optional campaign question for the given session / indices.
//
// Results are memoised per (jd, cv, session, index) in a small process-local
// TTL cache: every live turn calls this (RouteNextTurn, GenerateQuestion) and
// the JD / CV / question bank do not change within a session. Soft-failed or
// partial loads are never cached, so a transient DB error is retried next turn.
func HydrateSessionContext(ctx context.Context, jdID, cvID, sessionID string, questionIndex int) (*HydratedContext, error) {
	key := fmt.Sprintf("%s|%s|%s|%d", jdID, cvID, sessionID, questionIndex)
	if cached, ok := hydrateCache.get(key); ok {
		return cached.clone(), nil
	}
	out, complete := hydrateSessionContextUncached(ctx, jdID, cvID, sessionID, questionIndex)
	if complete {
		hydrateCache.put(key, out.clone())
	}
	return out, nil
}

// clone returns a copy whose slices are not shared with the cache.
func (h *HydratedContext) clone() *HydratedContext {
	if h == nil {
		return &HydratedContext{}
	}
	out := *h
	out.Competencies = append([]string(nil), h.Competencies...)
	return &out
}

// hydrateSessionContextUncached performs the Postgres reads. complete is false
// when any read failed for a reason other than "no rows".
func hydrateSessionContextUncached(ctx context.Context, jdID, cvID, sessionID string, questionIndex int) (out *HydratedContext, complete bool) {
	db, err := getHydrateDB()
	if err != nil {
		log.Printf("hydrate DB unavailable: %v", err)
		return &HydratedContext{}, false // soft-fail: AI still runs without context
	}

	out = &HydratedContext{}
	complete = true

	if jdID != "" {
		var text string
		var comps []byte
		err := db.QueryRowContext(ctx,
			`SELECT description_text, COALESCE(competencies::text, '[]') FROM job_descriptions WHERE id = $1`,
			jdID,
		).Scan(&text, &comps)
		if err == nil {
			out.JobDescriptionText = text
			var list []string
			if json.Unmarshal(comps, &list) == nil {
				out.Competencies = list
			} else {
				// competencies may be object — keep raw as single note
				out.Competencies = []string{string(comps)}
			}
		} else if err != sql.ErrNoRows {
			log.Printf("hydrate JD failed: %v", err)
			complete = false
		}
	}

	if cvID != "" {
		var raw []byte
		err := db.QueryRowContext(ctx,
			`SELECT COALESCE(structured_data::text, '{}') FROM cv_documents WHERE id = $1`,
			cvID,
		).Scan(&raw)
		if err == nil {
			out.CvDataJSON = string(raw)
		} else if err != sql.ErrNoRows {
			// fallback cache table
			_ = db.QueryRowContext(ctx,
				`SELECT COALESCE(structured_data::text, '{}') FROM cv_structured_data WHERE file_id = $1`,
				cvID,
			).Scan(&raw)
			if len(raw) > 0 {
				out.CvDataJSON = string(raw)
			} else {
				complete = false
			}
		}
	}

	bankIndex, hasBank := PrescribedBankIndex(questionIndex)
	if sessionID != "" && hasBank {
		loaded := false
		var snapshot []byte
		err := db.QueryRowContext(ctx, `
			SELECT COALESCE(i.questions_snapshot, '[]'::jsonb)
			FROM interview_sessions s
			JOIN invites i ON i.id = s.invite_id
			WHERE s.id = $1
		`, sessionID).Scan(&snapshot)
		if err == nil && len(snapshot) > 0 && string(snapshot) != "[]" && string(snapshot) != "null" {
			var items []struct {
				QuestionText   string `json:"question_text"`
				ExpectedAnswer string `json:"expected_answer"`
				Source         string `json:"source"`
				SortOrder      int    `json:"sort_order"`
			}
			if json.Unmarshal(snapshot, &items) == nil && bankIndex < len(items) {
				item := items[bankIndex]
				out.QuestionText = item.QuestionText
				out.ExpectedAnswer = item.ExpectedAnswer
				out.QuestionSource = item.Source
				loaded = true
			}
		}

		if !loaded {
			var qText, expected, source sql.NullString
			err := db.QueryRowContext(ctx, `
				SELECT cq.question_text, cq.expected_answer, cq.source
				FROM interview_sessions s
				JOIN campaign_questions cq ON cq.campaign_id = s.campaign_id
				WHERE s.id = $1
				ORDER BY cq.sort_order ASC, cq.created_at ASC
				OFFSET $2 LIMIT 1
			`, sessionID, bankIndex).Scan(&qText, &expected, &source)
			if err == nil {
				out.QuestionText = qText.String
				out.ExpectedAnswer = expected.String
				out.QuestionSource = source.String
			} else if err != sql.ErrNoRows {
				complete = false
			}
		}
	}

	return out, complete
}

// hydrateCache memoises HydrateSessionContext results. TTL and capacity are
// configurable via HYDRATE_CACHE_TTL (default 10m) / HYDRATE_CACHE_SIZE (2048).
var hydrateCache = newTTLCache[*HydratedContext](
	envInt("HYDRATE_CACHE_SIZE", 2048),
	envDuration("HYDRATE_CACHE_TTL", 10*time.Minute),
)

// ttlCache is a small mutex-guarded map with per-entry expiry and a hard
// capacity. On overflow it drops expired entries, then the entry closest to
// expiry (oldest insert), which is good enough for a few thousand sessions.
type ttlCache[V any] struct {
	mu      sync.Mutex
	entries map[string]ttlEntry[V]
	max     int
	ttl     time.Duration
	now     func() time.Time
}

type ttlEntry[V any] struct {
	value   V
	expires time.Time
}

func newTTLCache[V any](max int, ttl time.Duration) *ttlCache[V] {
	return &ttlCache[V]{
		entries: make(map[string]ttlEntry[V]),
		max:     max,
		ttl:     ttl,
		now:     time.Now,
	}
}

func (c *ttlCache[V]) get(key string) (V, bool) {
	c.mu.Lock()
	defer c.mu.Unlock()
	var zero V
	e, ok := c.entries[key]
	if !ok {
		return zero, false
	}
	if !c.now().Before(e.expires) {
		delete(c.entries, key)
		return zero, false
	}
	return e.value, true
}

func (c *ttlCache[V]) put(key string, value V) {
	if c.max <= 0 || c.ttl <= 0 {
		return
	}
	c.mu.Lock()
	defer c.mu.Unlock()
	now := c.now()
	if _, exists := c.entries[key]; !exists && len(c.entries) >= c.max {
		var oldestKey string
		var oldest time.Time
		for k, e := range c.entries {
			if !now.Before(e.expires) {
				delete(c.entries, k)
				continue
			}
			if oldestKey == "" || e.expires.Before(oldest) {
				oldestKey, oldest = k, e.expires
			}
		}
		if len(c.entries) >= c.max && oldestKey != "" {
			delete(c.entries, oldestKey)
		}
	}
	c.entries[key] = ttlEntry[V]{value: value, expires: now.Add(c.ttl)}
}
