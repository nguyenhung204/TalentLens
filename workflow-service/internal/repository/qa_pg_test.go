package repository

import (
	"context"
	"testing"
	"time"
)

func TestPGOfflineReadiness(t *testing.T) {
	p, db := openPG(t)
	ctx := context.Background()
	sessionID := seedBasicSession(t, db)

	seedQA(t, db, sessionID, 0, "intro", qaSeed{Answer: str("hello")})
	seedQA(t, db, sessionID, 1, "q1", qaSeed{AudioPath: str("audio/1.wav"), FeedbackJSON: str(`{"transcript_source": "offline"}`)})
	seedQA(t, db, sessionID, 2, "q2", qaSeed{AudioPath: str("audio/2.wav"), FeedbackJSON: str(`{"transcript_source": "live"}`)})
	// Whitespace-only path does not count as audio.
	seedQA(t, db, sessionID, 3, "q3", qaSeed{AudioPath: str("   ")})

	got, err := p.OfflineReadiness(ctx, sessionID)
	if err != nil {
		t.Fatalf("err = %v", err)
	}
	if got != (OfflineReadiness{WithAudio: 2, Decided: 1, RichMediaReady: false}) {
		t.Fatalf("got %+v, want {2 1 false}", got)
	}

	seedPipMedia(t, db, sessionID, "ready")
	got, err = p.OfflineReadiness(ctx, sessionID)
	if err != nil || !got.RichMediaReady {
		t.Fatalf("after pip ready: got %+v err=%v", got, err)
	}

	mustExec(t, db, `UPDATE interview_pip_media SET status = 'pending' WHERE session_id = $1`, sessionID)
	got, err = p.OfflineReadiness(ctx, sessionID)
	if err != nil || got.RichMediaReady {
		t.Fatalf("after pip pending: got %+v err=%v", got, err)
	}

	// Another session's rows never leak in.
	other := seedBasicSession(t, db)
	if got, err := p.OfflineReadiness(ctx, other); err != nil || got != (OfflineReadiness{}) {
		t.Fatalf("empty session: got %+v err=%v", got, err)
	}
}

func TestPGListAnswers(t *testing.T) {
	p, db := openPG(t)
	ctx := context.Background()
	sessionID := seedBasicSession(t, db)
	seedQA(t, db, sessionID, 1, "q1", qaSeed{Answer: str("yes"), AudioPath: str("audio/1.wav")})
	seedQA(t, db, sessionID, 2, "q2", qaSeed{})

	rows, err := p.ListAnswers(ctx, sessionID)
	if err != nil {
		t.Fatalf("err = %v", err)
	}
	if len(rows) != 2 {
		t.Fatalf("rows = %+v, want 2", rows)
	}
	byIndex := map[int]AnswerRow{}
	for _, r := range rows {
		byIndex[r.QuestionIndex] = r
	}
	if byIndex[1] != (AnswerRow{QuestionIndex: 1, Text: "yes", AudioPath: "audio/1.wav"}) {
		t.Fatalf("row 1 = %+v", byIndex[1])
	}
	if byIndex[2] != (AnswerRow{QuestionIndex: 2, Text: "", AudioPath: ""}) {
		t.Fatalf("row 2 (NULLs) = %+v, want empty strings", byIndex[2])
	}
	if rows, err := p.ListAnswers(ctx, seedBasicSession(t, db)); err != nil || len(rows) != 0 {
		t.Fatalf("empty session: rows=%v err=%v", rows, err)
	}
}

func TestPGAppendCrossAnswer(t *testing.T) {
	p, db := openPG(t)
	ctx := context.Background()
	sessionID := seedBasicSession(t, db)
	seedQA(t, db, sessionID, 1, "q1", qaSeed{})
	seedQA(t, db, sessionID, 2, "q2", qaSeed{Answer: str("untouched")})
	answer := func() string {
		return scanOne[string](t, db, `SELECT COALESCE(answer_text, '') FROM interview_qa WHERE session_id = $1 AND question_index = 1`, sessionID)
	}

	if err := p.AppendCrossAnswer(ctx, sessionID, 1, "first"); err != nil {
		t.Fatalf("append on NULL: %v", err)
	}
	if got := answer(); got != "first" {
		t.Fatalf("after first append = %q", got)
	}
	if err := p.AppendCrossAnswer(ctx, sessionID, 1, "first"); err != nil {
		t.Fatalf("append same: %v", err)
	}
	if got := answer(); got != "first" {
		t.Fatalf("same excerpt must not duplicate: %q", got)
	}
	if err := p.AppendCrossAnswer(ctx, sessionID, 1, "second"); err != nil {
		t.Fatalf("append other: %v", err)
	}
	if got := answer(); got != "first\nsecond" {
		t.Fatalf("after second append = %q", got)
	}
	if err := p.AppendCrossAnswer(ctx, sessionID, 1, "second"); err != nil {
		t.Fatalf("append second again: %v", err)
	}
	if got := answer(); got != "first\nsecond" {
		t.Fatalf("trailing excerpt must not be appended twice: %q", got)
	}
	if got := scanOne[string](t, db, `SELECT answer_text FROM interview_qa WHERE session_id = $1 AND question_index = 2`, sessionID); got != "untouched" {
		t.Fatalf("other index changed: %q", got)
	}
}

func TestPGUpsertExpectedConcepts(t *testing.T) {
	p, db := openPG(t)
	ctx := context.Background()
	sessionID := seedBasicSession(t, db)
	read := func(index int) (string, string) {
		var text, concepts string
		err := db.QueryRowContext(ctx, `SELECT question_text, expected_concepts::text FROM interview_qa WHERE session_id = $1 AND question_index = $2`, sessionID, index).Scan(&text, &concepts)
		if err != nil {
			t.Fatalf("read %d: %v", index, err)
		}
		return text, concepts
	}

	// insert: no row yet
	if err := p.UpsertExpectedConcepts(ctx, sessionID, 1, "What is Go?", `["goroutine"]`); err != nil {
		t.Fatalf("insert: %v", err)
	}
	if text, concepts := read(1); text != "What is Go?" || concepts != `["goroutine"]` {
		t.Fatalf("insert: text=%q concepts=%s", text, concepts)
	}
	// existing concepts are kept; existing question text is kept
	if err := p.UpsertExpectedConcepts(ctx, sessionID, 1, "replaced?", `["channel"]`); err != nil {
		t.Fatalf("second upsert: %v", err)
	}
	if text, concepts := read(1); text != "What is Go?" || concepts != `["goroutine"]` {
		t.Fatalf("must not overwrite: text=%q concepts=%s", text, concepts)
	}
	// '[]' concepts are overwritten
	seedQA(t, db, sessionID, 2, "q2", qaSeed{ExpectedJSON: str(`[]`)})
	if err := p.UpsertExpectedConcepts(ctx, sessionID, 2, "ignored", `["slice"]`); err != nil {
		t.Fatalf("upsert over []: %v", err)
	}
	if text, concepts := read(2); text != "q2" || concepts != `["slice"]` {
		t.Fatalf("[] overwrite: text=%q concepts=%s", text, concepts)
	}
	// blank question text takes the new one
	seedQA(t, db, sessionID, 3, "   ", qaSeed{ExpectedJSON: str(`["kept"]`)})
	if err := p.UpsertExpectedConcepts(ctx, sessionID, 3, "fresh text", `["new"]`); err != nil {
		t.Fatalf("upsert blank text: %v", err)
	}
	if text, concepts := read(3); text != "fresh text" || concepts != `["kept"]` {
		t.Fatalf("blank text: text=%q concepts=%s", text, concepts)
	}
	if n := scanOne[int](t, db, `SELECT COUNT(*)::int FROM interview_qa WHERE session_id = $1`, sessionID); n != 3 {
		t.Fatalf("row count = %d, want 3", n)
	}
}

// TestPGLoadEvaluationRows is the mutation target of spec §7.7: turning
// `question_index > 0` into `>= 0` in qa_repo.go must fail here.
func TestPGLoadEvaluationRows(t *testing.T) {
	p, db := openPG(t)
	ctx := context.Background()
	sessionID := seedBasicSession(t, db)
	corrected := time.Now().Add(-time.Minute)

	seedQA(t, db, sessionID, 0, "intro", qaSeed{Answer: str("hi")})
	// index 2 before 1 to pin ORDER BY question_index
	seedQA(t, db, sessionID, 2, "q2", qaSeed{Answer: str("a2"), CorrectedAt: &corrected,
		ExpectedJSON: str(`["x"]`), FeedbackJSON: str(`{"transcript_source": "offline"}`)})
	seedQA(t, db, sessionID, 1, "q1", qaSeed{})
	// another session must not leak
	seedQA(t, db, seedBasicSession(t, db), 1, "other", qaSeed{Answer: str("other")})

	rows, err := p.LoadEvaluationRows(ctx, sessionID)
	if err != nil {
		t.Fatalf("err = %v", err)
	}
	want := []EvaluationQARow{
		{QuestionIndex: 1, QuestionText: "q1", AnswerText: "", ExpectedConceptsJSON: "[]", FeedbackJSON: "{}", Corrected: false},
		{QuestionIndex: 2, QuestionText: "q2", AnswerText: "a2", ExpectedConceptsJSON: `["x"]`, FeedbackJSON: `{"transcript_source": "offline"}`, Corrected: true},
	}
	if len(rows) != len(want) {
		t.Fatalf("rows = %+v, want %+v (question_index 0 must be excluded)", rows, want)
	}
	for i := range want {
		if rows[i] != want[i] {
			t.Fatalf("row %d = %+v, want %+v", i, rows[i], want[i])
		}
	}
}

func TestPGUpsertEvaluationInput(t *testing.T) {
	p, db := openPG(t)
	ctx := context.Background()
	sessionID := seedBasicSession(t, db)
	readFeedback := func(index int) (string, string) {
		var text, feedback string
		err := db.QueryRowContext(ctx, `SELECT question_text, feedback::text FROM interview_qa WHERE session_id = $1 AND question_index = $2`, sessionID, index).Scan(&text, &feedback)
		if err != nil {
			t.Fatalf("read %d: %v", index, err)
		}
		return text, feedback
	}

	// insert: creates the row with feedback.evaluation_input
	if err := p.UpsertEvaluationInput(ctx, sessionID, 1, "q1", `{"rubric": "r1"}`); err != nil {
		t.Fatalf("insert: %v", err)
	}
	if text, feedback := readFeedback(1); text != "q1" || feedback != `{"evaluation_input": {"rubric": "r1"}}` {
		t.Fatalf("insert: text=%q feedback=%s", text, feedback)
	}
	// merge: other feedback keys survive, evaluation_input is replaced, text kept
	seedQA(t, db, sessionID, 2, "q2", qaSeed{FeedbackJSON: str(`{"transcript_source": "offline", "evaluation_input": {"rubric": "old"}}`)})
	if err := p.UpsertEvaluationInput(ctx, sessionID, 2, "other text", `{"rubric": "new"}`); err != nil {
		t.Fatalf("merge: %v", err)
	}
	text, feedback := readFeedback(2)
	if text != "q2" {
		t.Fatalf("merge must keep question_text: %q", text)
	}
	if feedback != `{"evaluation_input": {"rubric": "new"}, "transcript_source": "offline"}` {
		t.Fatalf("merge feedback = %s", feedback)
	}
	// NULL feedback + blank question text: feedback starts from {}, text is filled
	seedQA(t, db, sessionID, 3, "", qaSeed{})
	if err := p.UpsertEvaluationInput(ctx, sessionID, 3, "filled", `{"k": 1}`); err != nil {
		t.Fatalf("null feedback: %v", err)
	}
	if text, feedback := readFeedback(3); text != "filled" || feedback != `{"evaluation_input": {"k": 1}}` {
		t.Fatalf("null feedback: text=%q feedback=%s", text, feedback)
	}
}
