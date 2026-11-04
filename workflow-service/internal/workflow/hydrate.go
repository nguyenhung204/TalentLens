package workflow

import (
	"context"
	"encoding/json"
	"fmt"
	"log"
	"sync"
	"time"
)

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
	store := defaultStore
	if err := store.Connect(); err != nil {
		return 0, err
	}

	snapshot, err := store.QuestionsSnapshot(ctx, sessionID)
	if err == nil && len(snapshot) > 0 && string(snapshot) != "[]" && string(snapshot) != "null" {
		var items []json.RawMessage
		if json.Unmarshal(snapshot, &items) == nil && len(items) > 0 {
			return len(items), nil
		}
	}

	return store.CountCampaignQuestions(ctx, sessionID)
}

// HydrateSessionContext loads JD text, competencies, CV structured data, and
// optional campaign question for the given session / indices.
//
// Results are memoised per (jd, cv, session, index) in a small process-local
// TTL cache: every live turn calls this (RouteNextTurn, GenerateQuestion) and
// the JD / CV / question bank do not change within a session. Soft-failed or
// partial loads are never cached, so a transient DB error is retried next turn.
func HydrateSessionContext(ctx context.Context, jdID, cvID, sessionID string, questionIndex int) (*HydratedContext, error) {
	return hydrateSessionContextWith(ctx, defaultStore, jdID, cvID, sessionID, questionIndex)
}

// hydrateSessionContextWith is HydrateSessionContext against an explicit store.
func hydrateSessionContextWith(ctx context.Context, store Store, jdID, cvID, sessionID string, questionIndex int) (*HydratedContext, error) {
	key := fmt.Sprintf("%s|%s|%s|%d", jdID, cvID, sessionID, questionIndex)
	if cached, ok := hydrateCache.get(key); ok {
		return cached.clone(), nil
	}
	out, complete := hydrateSessionContextUncached(ctx, store, jdID, cvID, sessionID, questionIndex)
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
func hydrateSessionContextUncached(ctx context.Context, store Store, jdID, cvID, sessionID string, questionIndex int) (out *HydratedContext, complete bool) {
	if err := store.Connect(); err != nil {
		log.Printf("hydrate DB unavailable: %v", err)
		return &HydratedContext{}, false // soft-fail: AI still runs without context
	}

	out = &HydratedContext{}
	complete = true

	if jdID != "" {
		text, comps, found, err := store.JobDescription(ctx, jdID)
		if err == nil && found {
			out.JobDescriptionText = text
			var list []string
			if json.Unmarshal(comps, &list) == nil {
				out.Competencies = list
			} else {
				// competencies may be object - keep raw as single note
				out.Competencies = []string{string(comps)}
			}
		} else if err != nil {
			log.Printf("hydrate JD failed: %v", err)
			complete = false
		}
	}

	if cvID != "" {
		raw, found, err := store.CVStructuredData(ctx, cvID)
		if err == nil {
			if found {
				out.CvDataJSON = string(raw)
			}
		} else {
			// fallback cache table
			if fallback := store.CVStructuredDataFallback(ctx, cvID); len(fallback) > 0 {
				out.CvDataJSON = string(fallback)
			} else {
				complete = false
			}
		}
	}

	bankIndex, hasBank := PrescribedBankIndex(questionIndex)
	if sessionID != "" && hasBank {
		loaded := false
		snapshot, err := store.QuestionsSnapshot(ctx, sessionID)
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
			q, found, err := store.CampaignQuestionAt(ctx, sessionID, bankIndex)
			if err == nil {
				if found {
					out.QuestionText = q.Text
					out.ExpectedAnswer = q.ExpectedAnswer
					out.QuestionSource = q.Source
				}
			} else {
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

// reset drops every entry (SetDefaultStore: a new store must not be served
// rows memoised from the previous one).
func (c *ttlCache[V]) reset() {
	c.mu.Lock()
	defer c.mu.Unlock()
	c.entries = make(map[string]ttlEntry[V])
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
