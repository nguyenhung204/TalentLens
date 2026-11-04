package repository

import (
	"context"
	"testing"
	"time"
)

func intp(v int) *int              { return &v }
func floatp(v float64) *float64    { return &v }
func timep(v time.Time) *time.Time { return &v }

func TestPGSessionStats(t *testing.T) {
	_, db := openPG(t)
	ctx := context.Background()
	a := NewAnalytics(db)

	userID := seedUser(t, db)
	jdID := seedJobDescription(t, db, userID, "jd", nil)
	base := time.Date(2026, 1, 10, 12, 0, 0, 0, time.UTC)
	seedSession(t, db, userID, jdID, sessionSeed{Status: "completed", DurationSeconds: intp(100), OverallScore: floatp(80), CreatedAt: timep(base)})
	seedSession(t, db, userID, jdID, sessionSeed{Status: "completed", DurationSeconds: intp(50), OverallScore: floatp(40), CreatedAt: timep(base.Add(time.Hour))})
	seedSession(t, db, userID, jdID, sessionSeed{Status: "in_progress", DurationSeconds: intp(999), OverallScore: floatp(99), CreatedAt: timep(base.Add(2 * time.Hour))})
	// Outside the window: must not count.
	seedSession(t, db, userID, jdID, sessionSeed{Status: "completed", DurationSeconds: intp(1), OverallScore: floatp(1), CreatedAt: timep(base.Add(48 * time.Hour))})

	total, completed, avgDuration, avgScore, err := a.SessionStats(ctx, base.Add(-time.Minute), base.Add(3*time.Hour))
	if err != nil {
		t.Fatalf("err = %v", err)
	}
	if total != 3 || completed != 2 {
		t.Fatalf("total=%d completed=%d, want 3/2", total, completed)
	}
	if avgDuration == nil || *avgDuration != 75 {
		t.Fatalf("avgDuration = %v, want 75", avgDuration)
	}
	if avgScore == nil || *avgScore != 60 {
		t.Fatalf("avgScore = %v, want 60", avgScore)
	}
}

func TestPGSessionStatsEmptyRange(t *testing.T) {
	_, db := openPG(t)
	ctx := context.Background()
	a := NewAnalytics(db)

	userID := seedUser(t, db)
	jdID := seedJobDescription(t, db, userID, "jd", nil)
	base := time.Date(2026, 1, 10, 12, 0, 0, 0, time.UTC)
	seedSession(t, db, userID, jdID, sessionSeed{Status: "completed", DurationSeconds: intp(100), OverallScore: floatp(80), CreatedAt: timep(base)})

	total, completed, avgDuration, avgScore, err := a.SessionStats(ctx, base.Add(24*time.Hour), base.Add(48*time.Hour))
	if err != nil {
		t.Fatalf("err = %v", err)
	}
	if total != 0 || completed != 0 || avgDuration != nil || avgScore != nil {
		t.Fatalf("got %d %d %v %v, want 0 0 nil nil", total, completed, avgDuration, avgScore)
	}
	// Only non-completed sessions in range: counted, but averages stay nil.
	seedSession(t, db, userID, jdID, sessionSeed{Status: "interviewing", CreatedAt: timep(base.Add(30 * time.Hour))})
	total, completed, avgDuration, avgScore, err = a.SessionStats(ctx, base.Add(24*time.Hour), base.Add(48*time.Hour))
	if err != nil || total != 1 || completed != 0 || avgDuration != nil || avgScore != nil {
		t.Fatalf("got %d %d %v %v err=%v, want 1 0 nil nil", total, completed, avgDuration, avgScore, err)
	}
}
