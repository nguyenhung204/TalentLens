package workflow

import (
	"encoding/json"
	"os"
	"path/filepath"
	"testing"
)

func TestCanaryBucketMatchesSharedFixture(t *testing.T) {
	path := filepath.Join("..", "..", "..", "fixtures", "canary_session_ids.json")
	raw, err := os.ReadFile(path)
	if err != nil {
		t.Fatalf("read fixture: %v", err)
	}
	var rows []struct {
		SessionID string `json:"session_id"`
		Salt      string `json:"salt"`
		Bucket    int    `json:"bucket"`
	}
	if err := json.Unmarshal(raw, &rows); err != nil {
		t.Fatalf("unmarshal: %v", err)
	}
	for _, row := range rows {
		got := CanaryBucket(row.SessionID, row.Salt)
		if got != row.Bucket {
			t.Fatalf("session=%s salt=%s got=%d want=%d", row.SessionID, row.Salt, got, row.Bucket)
		}
	}
}

func TestTrimRecentHistory(t *testing.T) {
	var hist []ConversationEntry
	for i := 0; i < 10; i++ {
		hist = append(hist, ConversationEntry{Role: "assistant", Text: "q"})
	}
	got := TrimRecentHistory(hist, 5)
	if len(got) != 5 {
		t.Fatalf("len=%d", len(got))
	}
}

func TestPrepareRouteContextDoesNotTrimHistory(t *testing.T) {
	t.Setenv("CONTEXT_BUDGET_ENABLED", "true")
	t.Setenv("CONTEXT_BUDGET_CANARY_PERCENT", "100")
	var hist []ConversationEntry
	for i := 0; i < 10; i++ {
		hist = append(hist, ConversationEntry{Role: "assistant", Text: "q"})
	}
	out, jd, cv := PrepareRouteContext("sess-0001", hist, "Need Docker engineer", `{"skills":["Python"]}`)
	if len(out) != 10 {
		t.Fatalf("history should not be trimmed on Go side, got len=%d", len(out))
	}
	if jd == "(not specified)" && cv == "(not specified)" {
		t.Fatal("expected keywords")
	}
}

func TestPrepareRouteContextRespectsCanary(t *testing.T) {
	t.Setenv("CONTEXT_BUDGET_ENABLED", "true")
	t.Setenv("CONTEXT_BUDGET_CANARY_PERCENT", "0")
	hist := []ConversationEntry{{Role: "assistant", Text: "q"}}
	out, jd, cv := PrepareRouteContext("sess-0001", hist, "Need Docker engineer", `{"skills":["Python"]}`)
	if jd != "Need Docker engineer" || cv != `{"skills":["Python"]}` {
		t.Fatalf("canary 0%% should leave JD/CV unchanged: jd=%q cv=%q", jd, cv)
	}
	if len(out) != 1 {
		t.Fatalf("len=%d", len(out))
	}
}
