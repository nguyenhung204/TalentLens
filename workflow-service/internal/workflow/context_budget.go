package workflow

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"math/big"
	"os"
	"regexp"
	"strconv"
	"strings"
	"unicode/utf8"
)

const defaultRecentTurns = 5

var techTokenRe = regexp.MustCompile(`(?i)\b(?:[A-Z][a-zA-Z0-9+#.]{1,}|kubernetes|docker|react|angular|vue|python|java|golang|typescript|postgresql|mysql|redis|kafka|grpc|aws|gcp|azure|microservices?|devops|llm|rag|fastapi|nestjs|temporal)\b`)

// CanaryBucket returns 0..99 using the same algorithm as ai-service / api-gateway:
// int(sha256(utf8(session_id + ":" + salt)).hexdigest(), 16) % 100
func CanaryBucket(sessionID, salt string) int {
	payload := sessionID + ":" + salt
	sum := sha256.Sum256([]byte(payload))
	hexDigest := hex.EncodeToString(sum[:])
	n := new(big.Int)
	n.SetString(hexDigest, 16)
	mod := new(big.Int).Mod(n, big.NewInt(100))
	return int(mod.Int64())
}

// InCanary reports whether sessionID is in the canary cohort.
func InCanary(sessionID string, percent int, salt string) bool {
	if salt == "" {
		salt = envOr("CANARY_SESSION_SALT", "talentlens-canary-v1")
	}
	if percent >= 100 {
		return true
	}
	if percent <= 0 {
		return false
	}
	return CanaryBucket(sessionID, salt) < percent
}

// ContextBudgetEnabled reads CONTEXT_BUDGET_ENABLED (default true).
func ContextBudgetEnabled() bool {
	raw := strings.ToLower(strings.TrimSpace(os.Getenv("CONTEXT_BUDGET_ENABLED")))
	if raw == "0" || raw == "false" || raw == "off" || raw == "no" {
		return false
	}
	return true
}

// TrimRecentHistory keeps the last n conversation entries.
func TrimRecentHistory(history []ConversationEntry, n int) []ConversationEntry {
	if n <= 0 || len(history) == 0 {
		return nil
	}
	if len(history) <= n {
		out := make([]ConversationEntry, len(history))
		copy(out, history)
		return out
	}
	out := make([]ConversationEntry, n)
	copy(out, history[len(history)-n:])
	return out
}

// BuildKeywordContext extracts skill/tech keywords from JD text and optional CV JSON.
func BuildKeywordContext(jdText, cvJSON string, maxKeywords int) string {
	if maxKeywords <= 0 {
		maxKeywords = 40
	}
	seen := map[string]struct{}{}
	var found []string
	add := func(tok string) {
		t := strings.TrimSpace(tok)
		if t == "" {
			return
		}
		key := strings.ToLower(t)
		if _, ok := seen[key]; ok {
			return
		}
		seen[key] = struct{}{}
		found = append(found, t)
	}

	for _, m := range techTokenRe.FindAllString(jdText, -1) {
		add(m)
	}

	if cvJSON != "" {
		var data map[string]any
		if json.Unmarshal([]byte(cvJSON), &data) == nil {
			for _, key := range []string{"skills", "competencies", "technologies", "tools"} {
				switch v := data[key].(type) {
				case []any:
					for i, item := range v {
						if i >= 30 {
							break
						}
						add(stringify(item))
					}
				case string:
					for _, part := range strings.FieldsFunc(v, func(r rune) bool {
						return r == ',' || r == ';' || r == '/' || r == '|'
					}) {
						add(part)
					}
				}
			}
		} else {
			for _, m := range techTokenRe.FindAllString(cvJSON, -1) {
				add(m)
			}
		}
	}

	if len(found) == 0 {
		words := strings.Fields(jdText)
		for i, w := range words {
			if i >= 12 {
				break
			}
			if utf8.RuneCountInString(w) > 2 {
				add(w)
			}
		}
	}
	if len(found) == 0 {
		return "(not specified)"
	}
	if len(found) > maxKeywords {
		found = found[:maxKeywords]
	}
	return strings.Join(found, ", ")
}

func stringify(v any) string {
	switch t := v.(type) {
	case string:
		return t
	default:
		b, err := json.Marshal(t)
		if err != nil {
			return ""
		}
		return string(b)
	}
}

// PrepareRouteContext keyword-izes JD/CV when context budget + canary match.
// It does NOT trim conversation history — AI-service owns trim + rolling summary
// so dropped turns are not lost without compression.
func PrepareRouteContext(sessionID string, history []ConversationEntry, jdText, cvSummary string) (outHistory []ConversationEntry, jdOut, cvOut string) {
	outHistory = history
	jdOut, cvOut = jdText, cvSummary
	if !ContextBudgetEnabled() {
		return outHistory, jdOut, cvOut
	}
	percent := 100
	if raw := strings.TrimSpace(os.Getenv("CONTEXT_BUDGET_CANARY_PERCENT")); raw != "" {
		if n, err := strconv.Atoi(raw); err == nil {
			percent = n
		}
	}
	if !InCanary(sessionID, percent, "") {
		return outHistory, jdOut, cvOut
	}
	// Keywordize full CV JSON first (never truncate mid-JSON before extract).
	jdOut = BuildKeywordContext(jdText, "", 40)
	cvOut = BuildKeywordContext("", cvSummary, 40)
	return outHistory, jdOut, cvOut
}
