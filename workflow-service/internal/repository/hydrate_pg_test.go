package repository

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"testing"
	"time"

	"github.com/google/uuid"
)

func TestPGJobDescription(t *testing.T) {
	p, db := openPG(t)
	ctx := context.Background()
	userID := seedUser(t, db)

	t.Run("row without competencies yields [] and found", func(t *testing.T) {
		jdID := seedJobDescription(t, db, userID, "Senior Go engineer", nil)
		text, competencies, found, err := p.JobDescription(ctx, jdID)
		if err != nil {
			t.Fatalf("err = %v", err)
		}
		if !found || text != "Senior Go engineer" || string(competencies) != "[]" {
			t.Fatalf("got found=%v text=%q competencies=%s", found, text, competencies)
		}
	})

	t.Run("row with competencies returns the raw JSON", func(t *testing.T) {
		jdID := seedJobDescription(t, db, userID, "Backend", str(`[{"name": "Go"}]`))
		_, competencies, found, err := p.JobDescription(ctx, jdID)
		if err != nil || !found {
			t.Fatalf("found=%v err=%v", found, err)
		}
		if string(competencies) != `[{"name": "Go"}]` {
			t.Fatalf("competencies = %s", competencies)
		}
	})

	t.Run("missing row is found=false with nil error", func(t *testing.T) {
		text, competencies, found, err := p.JobDescription(ctx, uuid.NewString())
		if err != nil || found || text != "" || competencies != nil {
			t.Fatalf("got text=%q competencies=%v found=%v err=%v", text, competencies, found, err)
		}
	})
}

func TestPGCVStructuredData(t *testing.T) {
	p, db := openPG(t)
	ctx := context.Background()
	userID := seedUser(t, db)

	t.Run("row with structured_data", func(t *testing.T) {
		cvID := seedCVDocument(t, db, userID, str(`{"skills": ["go"]}`))
		raw, found, err := p.CVStructuredData(ctx, cvID)
		if err != nil || !found {
			t.Fatalf("found=%v err=%v", found, err)
		}
		if string(raw) != `{"skills": ["go"]}` {
			t.Fatalf("raw = %s", raw)
		}
	})

	t.Run("row with NULL structured_data yields {}", func(t *testing.T) {
		cvID := seedCVDocument(t, db, userID, nil)
		raw, found, err := p.CVStructuredData(ctx, cvID)
		if err != nil || !found || string(raw) != "{}" {
			t.Fatalf("raw=%s found=%v err=%v", raw, found, err)
		}
	})

	t.Run("missing row is found=false with nil error", func(t *testing.T) {
		raw, found, err := p.CVStructuredData(ctx, uuid.NewString())
		if err != nil || found || raw != nil {
			t.Fatalf("raw=%v found=%v err=%v", raw, found, err)
		}
	})
}

func TestPGCVStructuredDataFallback(t *testing.T) {
	p, db := openPG(t)
	ctx := context.Background()
	userID := seedUser(t, db)
	cvID := seedCVDocument(t, db, userID, nil)
	seedCVStructuredData(t, db, cvID, userID, `{"source": "cache"}`)

	if raw := p.CVStructuredDataFallback(ctx, cvID); string(raw) != `{"source": "cache"}` {
		t.Fatalf("cached raw = %s", raw)
	}
	if raw := p.CVStructuredDataFallback(ctx, uuid.NewString()); len(raw) != 0 {
		t.Fatalf("missing row: raw = %q, want empty", raw)
	}
	// A malformed id is a query error, swallowed by design (best-effort).
	if raw := p.CVStructuredDataFallback(ctx, "not-a-uuid"); len(raw) != 0 {
		t.Fatalf("invalid id: raw = %q, want empty", raw)
	}
}

func TestPGQuestionsSnapshot(t *testing.T) {
	p, db := openPG(t)
	ctx := context.Background()

	t.Run("invite with snapshot", func(t *testing.T) {
		fx := seedCampaignSession(t, db, str(`[{"question_text": "Q1", "sort_order": 0}]`))
		snapshot, err := p.QuestionsSnapshot(ctx, fx.SessionID)
		if err != nil {
			t.Fatalf("err = %v", err)
		}
		// jsonb re-orders object keys, so compare the decoded value.
		var got []map[string]interface{}
		if err := json.Unmarshal(snapshot, &got); err != nil {
			t.Fatalf("snapshot %s: %v", snapshot, err)
		}
		if len(got) != 1 || got[0]["question_text"] != "Q1" || got[0]["sort_order"] != float64(0) {
			t.Fatalf("snapshot = %s", snapshot)
		}
	})

	t.Run("invite without snapshot yields []", func(t *testing.T) {
		fx := seedCampaignSession(t, db, nil)
		snapshot, err := p.QuestionsSnapshot(ctx, fx.SessionID)
		if err != nil || string(snapshot) != "[]" {
			t.Fatalf("snapshot=%s err=%v", snapshot, err)
		}
	})

	t.Run("session without invite is sql.ErrNoRows", func(t *testing.T) {
		sessionID := seedBasicSession(t, db)
		if _, err := p.QuestionsSnapshot(ctx, sessionID); !errors.Is(err, sql.ErrNoRows) {
			t.Fatalf("err = %v, want sql.ErrNoRows", err)
		}
	})

	t.Run("missing session is sql.ErrNoRows", func(t *testing.T) {
		if _, err := p.QuestionsSnapshot(ctx, uuid.NewString()); !errors.Is(err, sql.ErrNoRows) {
			t.Fatalf("err = %v, want sql.ErrNoRows", err)
		}
	})
}

func TestPGCountCampaignQuestions(t *testing.T) {
	p, db := openPG(t)
	ctx := context.Background()
	now := time.Now()

	fx := seedCampaignSession(t, db, nil)
	seedCampaignQuestion(t, db, fx.CampaignID, 0, "Q0", "", "hr", now)
	seedCampaignQuestion(t, db, fx.CampaignID, 1, "Q1", "", "hr", now)
	// Another campaign's questions must not leak into the count.
	other := seedCampaignSession(t, db, nil)
	seedCampaignQuestion(t, db, other.CampaignID, 0, "Other", "", "hr", now)

	if n, err := p.CountCampaignQuestions(ctx, fx.SessionID); err != nil || n != 2 {
		t.Fatalf("count = %d, err = %v, want 2", n, err)
	}
	noCampaign := seedBasicSession(t, db)
	if n, err := p.CountCampaignQuestions(ctx, noCampaign); err != nil || n != 0 {
		t.Fatalf("no campaign: count = %d, err = %v, want 0", n, err)
	}
	if n, err := p.CountCampaignQuestions(ctx, uuid.NewString()); err != nil || n != 0 {
		t.Fatalf("missing session: count = %d, err = %v, want 0", n, err)
	}
}

func TestPGCampaignQuestionAt(t *testing.T) {
	p, db := openPG(t)
	ctx := context.Background()
	base := time.Now().Add(-time.Hour)

	fx := seedCampaignSession(t, db, nil)
	// Inserted out of order on purpose: sort_order (then created_at) decides,
	// not insertion order. (campaign_id, sort_order) is unique, so the
	// created_at tie-break can only be exercised across equal sort_order rows
	// that the schema forbids; the order is pinned via sort_order here.
	seedCampaignQuestion(t, db, fx.CampaignID, 1, "second", "exp2", "cv_verify", base)
	seedCampaignQuestion(t, db, fx.CampaignID, 0, "first", "exp1", "hr", base.Add(time.Minute))

	q, found, err := p.CampaignQuestionAt(ctx, fx.SessionID, 0)
	if err != nil || !found {
		t.Fatalf("offset 0: found=%v err=%v", found, err)
	}
	if q != (CampaignQuestion{Text: "first", ExpectedAnswer: "exp1", Source: "hr"}) {
		t.Fatalf("offset 0: %+v", q)
	}
	q, found, err = p.CampaignQuestionAt(ctx, fx.SessionID, 1)
	if err != nil || !found {
		t.Fatalf("offset 1: found=%v err=%v", found, err)
	}
	if q != (CampaignQuestion{Text: "second", ExpectedAnswer: "exp2", Source: "cv_verify"}) {
		t.Fatalf("offset 1: %+v", q)
	}
	q, found, err = p.CampaignQuestionAt(ctx, fx.SessionID, 2)
	if err != nil || found || q != (CampaignQuestion{}) {
		t.Fatalf("offset 2: q=%+v found=%v err=%v, want not found", q, found, err)
	}
}

func TestPGGreetingContext(t *testing.T) {
	p, db := openPG(t)
	ctx := context.Background()

	t.Run("campaign session yields organization name and JD title", func(t *testing.T) {
		fx := seedCampaignSession(t, db, nil)
		company, position, found, err := p.GreetingContext(ctx, fx.SessionID)
		if err != nil || !found || company != "Org" || position != "JD" {
			t.Fatalf("got company=%q position=%q found=%v err=%v", company, position, found, err)
		}
	})

	t.Run("session without campaign has no company", func(t *testing.T) {
		userID := seedUser(t, db)
		jdID := seedJobDescription(t, db, userID, "jd text", nil)
		sessionID := seedSession(t, db, userID, jdID, sessionSeed{Status: "interviewing"})
		company, position, found, err := p.GreetingContext(ctx, sessionID)
		if err != nil || !found || company != "" || position != "JD" {
			t.Fatalf("got company=%q position=%q found=%v err=%v", company, position, found, err)
		}
	})

	t.Run("missing session is found=false with nil error", func(t *testing.T) {
		company, position, found, err := p.GreetingContext(ctx, uuid.NewString())
		if err != nil || found || company != "" || position != "" {
			t.Fatalf("got company=%q position=%q found=%v err=%v", company, position, found, err)
		}
	})
}
