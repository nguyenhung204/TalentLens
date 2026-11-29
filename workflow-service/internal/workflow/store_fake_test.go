package workflow

import (
	"context"
	"database/sql"
	"errors"
	"testing"

	"github.com/ai-interview/workflow-service/internal/repository"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

// fakeStore is an in-memory Store that records every call, so the logic
// around the repository (what is read, what is written, how errors map) is
// pinned without a database. The SQL itself is exercised by the repository
// against Postgres (see the P17 report).
type fakeStore struct {
	connectErr error

	jdText  string
	jdComps []byte
	jdFound bool
	jdErr   error

	cvRaw      []byte
	cvFound    bool
	cvErr      error
	cvFallback []byte

	snapshot    []byte
	snapshotErr error

	campaignCount    int
	campaignCountErr error
	campaignQ        repository.CampaignQuestion
	campaignQFound   bool
	campaignQErr     error

	readiness    repository.OfflineReadiness
	readinessErr error
	answers      []repository.AnswerRow
	answersErr   error

	evalRows    []repository.EvaluationQARow
	evalRowsErr error

	calls []string

	crossArgs     []interface{}
	crossErr      error
	conceptsArgs  []interface{}
	conceptsErr   error
	evalInputs    [][]interface{}
	greetCompany  string
	greetPosition string
	greetFound    bool
	greetErr      error
	auditRow      *repository.AuditLogRow
	auditErr      error
	offsetAsked   int
}

func (f *fakeStore) rec(name string) { f.calls = append(f.calls, name) }

func (f *fakeStore) Connect() error { f.rec("Connect"); return f.connectErr }
func (f *fakeStore) JobDescription(context.Context, string) (string, []byte, bool, error) {
	f.rec("JobDescription")
	return f.jdText, f.jdComps, f.jdFound, f.jdErr
}
func (f *fakeStore) GreetingContext(context.Context, string) (string, string, bool, error) {
	f.rec("GreetingContext")
	return f.greetCompany, f.greetPosition, f.greetFound, f.greetErr
}
func (f *fakeStore) CVStructuredData(context.Context, string) ([]byte, bool, error) {
	f.rec("CVStructuredData")
	return f.cvRaw, f.cvFound, f.cvErr
}
func (f *fakeStore) CVStructuredDataFallback(context.Context, string) []byte {
	f.rec("CVStructuredDataFallback")
	return f.cvFallback
}
func (f *fakeStore) QuestionsSnapshot(context.Context, string) ([]byte, error) {
	f.rec("QuestionsSnapshot")
	return f.snapshot, f.snapshotErr
}
func (f *fakeStore) CountCampaignQuestions(context.Context, string) (int, error) {
	f.rec("CountCampaignQuestions")
	return f.campaignCount, f.campaignCountErr
}
func (f *fakeStore) CampaignQuestionAt(_ context.Context, _ string, offset int) (repository.CampaignQuestion, bool, error) {
	f.rec("CampaignQuestionAt")
	f.offsetAsked = offset
	return f.campaignQ, f.campaignQFound, f.campaignQErr
}
func (f *fakeStore) OfflineReadiness(context.Context, string) (repository.OfflineReadiness, error) {
	f.rec("OfflineReadiness")
	return f.readiness, f.readinessErr
}
func (f *fakeStore) ListAnswers(context.Context, string) ([]repository.AnswerRow, error) {
	f.rec("ListAnswers")
	return f.answers, f.answersErr
}
func (f *fakeStore) AppendCrossAnswer(_ context.Context, sid string, idx int, excerpt string) error {
	f.rec("AppendCrossAnswer")
	f.crossArgs = []interface{}{sid, idx, excerpt}
	return f.crossErr
}
func (f *fakeStore) UpsertExpectedConcepts(_ context.Context, sid string, idx int, qt, concepts string) error {
	f.rec("UpsertExpectedConcepts")
	f.conceptsArgs = []interface{}{sid, idx, qt, concepts}
	return f.conceptsErr
}
func (f *fakeStore) LoadEvaluationRows(context.Context, string) ([]repository.EvaluationQARow, error) {
	f.rec("LoadEvaluationRows")
	return f.evalRows, f.evalRowsErr
}
func (f *fakeStore) UpsertEvaluationInput(_ context.Context, sid string, idx int, qt, payload string) error {
	f.rec("UpsertEvaluationInput")
	f.evalInputs = append(f.evalInputs, []interface{}{sid, idx, qt, payload})
	return nil
}
func (f *fakeStore) InsertAuditLog(_ context.Context, row repository.AuditLogRow) error {
	f.rec("InsertAuditLog")
	f.auditRow = &row
	return f.auditErr
}

func TestCountPrescribedQuestions_SnapshotThenCampaign(t *testing.T) {
	old := defaultStore
	t.Cleanup(func() { defaultStore = old })

	f := &fakeStore{snapshot: []byte(`[{"question_text":"a"},{"question_text":"b"}]`)}
	SetDefaultStore(f)
	n, err := CountPrescribedQuestions(context.Background(), "s1")
	require.NoError(t, err)
	assert.Equal(t, 2, n)
	assert.NotContains(t, f.calls, "CountCampaignQuestions")

	f = &fakeStore{snapshot: []byte(`[]`), campaignCount: 5}
	SetDefaultStore(f)
	n, err = CountPrescribedQuestions(context.Background(), "s1")
	require.NoError(t, err)
	assert.Equal(t, 5, n)

	f = &fakeStore{snapshotErr: sql.ErrNoRows, campaignCount: 3}
	SetDefaultStore(f)
	n, err = CountPrescribedQuestions(context.Background(), "s1")
	require.NoError(t, err)
	assert.Equal(t, 3, n)

	f = &fakeStore{connectErr: errors.New("down")}
	SetDefaultStore(f)
	_, err = CountPrescribedQuestions(context.Background(), "s1")
	assert.EqualError(t, err, "down")

	n, err = CountPrescribedQuestions(context.Background(), "")
	require.NoError(t, err)
	assert.Equal(t, 0, n)
}

// SetDefaultStore drops hydrate cache: a context memoised from store A must
// not be served once the process-wide store is swapped to B (B3). Uses the
// global store, so no t.Parallel (see the comment on defaultStore).
func TestSetDefaultStore_DropsHydrateCache(t *testing.T) {
	old := defaultStore
	t.Cleanup(func() { SetDefaultStore(old) })
	ctx := context.Background()

	a := &fakeStore{jdText: "JD from A", jdComps: []byte(`["a"]`), jdFound: true}
	SetDefaultStore(a)
	out, err := HydrateSessionContext(ctx, "jd-reset", "", "", 0)
	require.NoError(t, err)
	assert.Equal(t, "JD from A", out.JobDescriptionText)

	// second call is served from the cache: store A is not read again
	callsBefore := len(a.calls)
	out, err = HydrateSessionContext(ctx, "jd-reset", "", "", 0)
	require.NoError(t, err)
	assert.Equal(t, "JD from A", out.JobDescriptionText)
	assert.Equal(t, callsBefore, len(a.calls), "cache hit must not touch the store")

	b := &fakeStore{jdText: "JD from B", jdComps: []byte(`["b"]`), jdFound: true}
	SetDefaultStore(b)
	out, err = HydrateSessionContext(ctx, "jd-reset", "", "", 0)
	require.NoError(t, err)
	assert.Equal(t, "JD from B", out.JobDescriptionText, "stale entry from store A must be dropped")
	assert.Equal(t, []string{"b"}, out.Competencies)
	assert.Contains(t, b.calls, "JobDescription")

	// nil is ignored: store and cache stay as they are
	SetDefaultStore(nil)
	assert.Same(t, b, defaultStore.(*fakeStore))
	callsBefore = len(b.calls)
	out, err = HydrateSessionContext(ctx, "jd-reset", "", "", 0)
	require.NoError(t, err)
	assert.Equal(t, "JD from B", out.JobDescriptionText)
	assert.Equal(t, callsBefore, len(b.calls), "SetDefaultStore(nil) must keep the cache")
}

func TestHydrate_JDCompetenciesAndCompleteFlag(t *testing.T) {
	f := &fakeStore{jdText: "JD", jdComps: []byte(`["go","sql"]`), jdFound: true}
	out, complete := hydrateSessionContextUncached(context.Background(), f, "jd-1", "", "", 0)
	assert.True(t, complete)
	assert.Equal(t, "JD", out.JobDescriptionText)
	assert.Equal(t, []string{"go", "sql"}, out.Competencies)

	// competencies that are not a string array are kept raw as one note
	f = &fakeStore{jdText: "JD", jdComps: []byte(`{"a":1}`), jdFound: true}
	out, _ = hydrateSessionContextUncached(context.Background(), f, "jd-1", "", "", 0)
	assert.Equal(t, []string{`{"a":1}`}, out.Competencies)

	// no row is fine and still complete; a read error is not complete
	f = &fakeStore{}
	_, complete = hydrateSessionContextUncached(context.Background(), f, "jd-1", "", "", 0)
	assert.True(t, complete)
	f = &fakeStore{jdErr: errors.New("boom")}
	_, complete = hydrateSessionContextUncached(context.Background(), f, "jd-1", "", "", 0)
	assert.False(t, complete)

	// DB unavailable: soft-fail, nothing else is queried
	f = &fakeStore{connectErr: errors.New("down")}
	out, complete = hydrateSessionContextUncached(context.Background(), f, "jd-1", "cv-1", "s", 1)
	assert.False(t, complete)
	assert.Equal(t, &HydratedContext{}, out)
	assert.Equal(t, []string{"Connect"}, f.calls)
}

func TestHydrate_CVFallbackPaths(t *testing.T) {
	ctx := context.Background()

	f := &fakeStore{cvRaw: []byte(`{"x":1}`), cvFound: true}
	out, complete := hydrateSessionContextUncached(ctx, f, "", "cv", "", 0)
	assert.True(t, complete)
	assert.Equal(t, `{"x":1}`, out.CvDataJSON)

	f = &fakeStore{} // no row in cv_documents: no fallback, still complete
	out, complete = hydrateSessionContextUncached(ctx, f, "", "cv", "", 0)
	assert.True(t, complete)
	assert.Equal(t, "", out.CvDataJSON)
	assert.NotContains(t, f.calls, "CVStructuredDataFallback")

	f = &fakeStore{cvErr: errors.New("boom"), cvFallback: []byte(`{"y":2}`)}
	out, complete = hydrateSessionContextUncached(ctx, f, "", "cv", "", 0)
	assert.True(t, complete)
	assert.Equal(t, `{"y":2}`, out.CvDataJSON)

	f = &fakeStore{cvErr: errors.New("boom")}
	_, complete = hydrateSessionContextUncached(ctx, f, "", "cv", "", 0)
	assert.False(t, complete)
}

func TestHydrate_PrescribedQuestionSources(t *testing.T) {
	ctx := context.Background()

	// invite snapshot wins; workflow index 2 -> bank item 1
	f := &fakeStore{snapshot: []byte(`[{"question_text":"q0","expected_answer":"e0","source":"hr"},{"question_text":"q1","expected_answer":"e1","source":"bank"}]`)}
	out, complete := hydrateSessionContextUncached(ctx, f, "", "", "s", 2)
	assert.True(t, complete)
	assert.Equal(t, "q1", out.QuestionText)
	assert.Equal(t, "e1", out.ExpectedAnswer)
	assert.Equal(t, "bank", out.QuestionSource)
	assert.NotContains(t, f.calls, "CampaignQuestionAt")

	// empty snapshot -> live campaign question at offset index-1
	f = &fakeStore{snapshot: []byte(`[]`), campaignQ: repository.CampaignQuestion{Text: "cq", ExpectedAnswer: "ce", Source: "campaign"}, campaignQFound: true}
	out, complete = hydrateSessionContextUncached(ctx, f, "", "", "s", 3)
	assert.True(t, complete)
	assert.Equal(t, "cq", out.QuestionText)
	assert.Equal(t, 2, f.offsetAsked)

	// snapshot shorter than the index falls through to the campaign query
	f = &fakeStore{snapshot: []byte(`[{"question_text":"q0"}]`), campaignQFound: false}
	out, complete = hydrateSessionContextUncached(ctx, f, "", "", "s", 5)
	assert.True(t, complete)
	assert.Equal(t, "", out.QuestionText)
	assert.Contains(t, f.calls, "CampaignQuestionAt")

	// campaign read error -> incomplete
	f = &fakeStore{snapshotErr: sql.ErrNoRows, campaignQErr: errors.New("boom")}
	_, complete = hydrateSessionContextUncached(ctx, f, "", "", "s", 1)
	assert.False(t, complete)

	// greeting (index 0) never reads a prescribed question
	f = &fakeStore{}
	hydrateSessionContextUncached(ctx, f, "", "", "s", 0)
	assert.Equal(t, []string{"Connect"}, f.calls)
}

func TestCheckOfflineReady_UsesStore(t *testing.T) {
	ctx := context.Background()

	a := NewInterviewActivitiesWithClient(&mockAIServiceClient{}, nil).withStore(&fakeStore{
		readiness: repository.OfflineReadiness{WithAudio: 3, Decided: 3, RichMediaReady: true},
	})
	st, err := a.CheckOfflineReady(ctx, CheckOfflineReadyInput{SessionID: "s"})
	require.NoError(t, err)
	assert.Equal(t, &OfflineReadyStatus{Ready: true, WithAudio: 3, Decided: 3, RichMediaReady: true}, st)

	a.withStore(&fakeStore{readiness: repository.OfflineReadiness{WithAudio: 3, Decided: 2, RichMediaReady: true}})
	st, _ = a.CheckOfflineReady(ctx, CheckOfflineReadyInput{SessionID: "s"})
	assert.False(t, st.Ready)

	a.withStore(&fakeStore{readiness: repository.OfflineReadiness{RichMediaReady: false}})
	st, _ = a.CheckOfflineReady(ctx, CheckOfflineReadyInput{SessionID: "s"})
	assert.False(t, st.Ready)

	a.withStore(&fakeStore{connectErr: errors.New("down")})
	_, err = a.CheckOfflineReady(ctx, CheckOfflineReadyInput{SessionID: "s"})
	assert.EqualError(t, err, "CheckOfflineReady db: down")

	a.withStore(&fakeStore{readinessErr: errors.New("bad")})
	_, err = a.CheckOfflineReady(ctx, CheckOfflineReadyInput{SessionID: "s"})
	assert.EqualError(t, err, "CheckOfflineReady query: bad")

	f := &fakeStore{}
	a.withStore(f)
	st, err = a.CheckOfflineReady(ctx, CheckOfflineReadyInput{})
	require.NoError(t, err)
	assert.True(t, st.Ready)
	assert.Empty(t, f.calls)
}

func TestSyncPendingAnswers_MergesStoredAnswers(t *testing.T) {
	ctx := context.Background()
	f := &fakeStore{answers: []repository.AnswerRow{
		{QuestionIndex: 1, Text: "from db", AudioPath: "a/1.webm"},
		{QuestionIndex: 2, Text: "   ", AudioPath: ""},
	}}
	a := NewInterviewActivitiesWithClient(&mockAIServiceClient{}, nil).withStore(f)

	in := []PendingAnswer{
		{QuestionIndex: 1, AnswerText: "live"},
		{QuestionIndex: 2, AnswerText: "keep"},
		{QuestionIndex: 3, AnswerText: "untouched"},
	}
	out, err := a.SyncPendingAnswers(ctx, SyncPendingAnswersInput{SessionID: "s", Pending: in})
	require.NoError(t, err)
	assert.Equal(t, "from db", out[0].AnswerText)
	assert.Equal(t, "a/1.webm", out[0].AnswerAudioPath)
	assert.Equal(t, "keep", out[1].AnswerText)
	assert.Equal(t, "untouched", out[2].AnswerText)
	assert.Equal(t, "live", in[0].AnswerText, "input slice must not be mutated")

	// empty input short-circuits before touching the store
	f2 := &fakeStore{}
	a.withStore(f2)
	_, err = a.SyncPendingAnswers(ctx, SyncPendingAnswersInput{SessionID: "s"})
	require.NoError(t, err)
	assert.Empty(t, f2.calls)

	a.withStore(&fakeStore{connectErr: errors.New("down")})
	_, err = a.SyncPendingAnswers(ctx, SyncPendingAnswersInput{SessionID: "s", Pending: in})
	assert.EqualError(t, err, "SyncPendingAnswers db: down")

	a.withStore(&fakeStore{answersErr: errors.New("bad")})
	_, err = a.SyncPendingAnswers(ctx, SyncPendingAnswersInput{SessionID: "s", Pending: in})
	assert.EqualError(t, err, "SyncPendingAnswers query: bad")
}

func TestAppendCrossAnswer_UsesStore(t *testing.T) {
	ctx := context.Background()
	f := &fakeStore{}
	a := NewInterviewActivitiesWithClient(&mockAIServiceClient{}, nil).withStore(f)

	require.NoError(t, a.AppendCrossAnswer(ctx, AppendCrossAnswerInput{SessionID: "s", QuestionIndex: 2, Excerpt: "  hello  "}))
	assert.Equal(t, []interface{}{"s", 2, "hello"}, f.crossArgs)

	// guards: no write for index<=0, blank excerpt or blank session
	f = &fakeStore{}
	a.withStore(f)
	for _, in := range []AppendCrossAnswerInput{
		{SessionID: "s", QuestionIndex: 0, Excerpt: "x"},
		{SessionID: "s", QuestionIndex: 1, Excerpt: "  "},
		{SessionID: "", QuestionIndex: 1, Excerpt: "x"},
	} {
		require.NoError(t, a.AppendCrossAnswer(ctx, in))
	}
	assert.Empty(t, f.calls)

	a.withStore(&fakeStore{connectErr: errors.New("down")})
	assert.EqualError(t, a.AppendCrossAnswer(ctx, AppendCrossAnswerInput{SessionID: "s", QuestionIndex: 1, Excerpt: "x"}), "AppendCrossAnswer db: down")
	a.withStore(&fakeStore{crossErr: errors.New("bad")})
	assert.EqualError(t, a.AppendCrossAnswer(ctx, AppendCrossAnswerInput{SessionID: "s", QuestionIndex: 1, Excerpt: "x"}), "AppendCrossAnswer update: bad")
}

func TestPersistExpectedConcepts_UsesStore(t *testing.T) {
	ctx := context.Background()
	f := &fakeStore{}
	a := NewInterviewActivitiesWithClient(&mockAIServiceClient{}, nil).withStore(f)

	a.persistExpectedConcepts(ctx, "s", &QuestionRecord{QuestionIndex: 2, QuestionText: " Q? ", ExpectedConcepts: []string{"a", "b"}})
	assert.Equal(t, []interface{}{"s", 2, "Q?", `["a","b"]`}, f.conceptsArgs)

	// falls back to Text then QuestionID for the stored question text
	a.persistExpectedConcepts(ctx, "s", &QuestionRecord{QuestionIndex: 1, Text: "T", ExpectedConcepts: []string{"a"}})
	assert.Equal(t, "T", f.conceptsArgs[2])
	a.persistExpectedConcepts(ctx, "s", &QuestionRecord{QuestionIndex: 1, QuestionID: "qid", ExpectedConcepts: []string{"a"}})
	assert.Equal(t, "qid", f.conceptsArgs[2])

	// guards: nothing is written (or connected) when there is nothing to store
	f = &fakeStore{}
	a.withStore(f)
	a.persistExpectedConcepts(ctx, "", &QuestionRecord{QuestionIndex: 1, ExpectedConcepts: []string{"a"}})
	a.persistExpectedConcepts(ctx, "s", &QuestionRecord{QuestionIndex: 0, ExpectedConcepts: []string{"a"}})
	a.persistExpectedConcepts(ctx, "s", &QuestionRecord{QuestionIndex: 1})
	a.persistExpectedConcepts(ctx, "s", nil)
	assert.Empty(t, f.calls)

	// best effort: DB down or write failure never panics / propagates
	a.withStore(&fakeStore{connectErr: errors.New("down")})
	a.persistExpectedConcepts(ctx, "s", &QuestionRecord{QuestionIndex: 1, ExpectedConcepts: []string{"a"}})
	a.withStore(&fakeStore{conceptsErr: errors.New("bad")})
	a.persistExpectedConcepts(ctx, "s", &QuestionRecord{QuestionIndex: 1, ExpectedConcepts: []string{"a"}})
}

func TestEvaluationRows_LoadAndPersistThroughStore(t *testing.T) {
	ctx := context.Background()
	f := &fakeStore{evalRows: []repository.EvaluationQARow{
		{QuestionIndex: 1, QuestionText: "Q1", AnswerText: "A1", ExpectedConceptsJSON: `["x","y"]`, FeedbackJSON: `{"k":1}`, Corrected: true},
		{QuestionIndex: 2, QuestionText: "Q2", ExpectedConceptsJSON: `not json`, FeedbackJSON: `{}`},
	}}
	rows, err := loadEvaluationRows(ctx, f, "s")
	require.NoError(t, err)
	require.Len(t, rows, 2)
	assert.Equal(t, []string{"x", "y"}, rows[0].ExpectedConcepts)
	assert.Equal(t, `{"k":1}`, string(rows[0].Feedback))
	assert.True(t, rows[0].Corrected)
	assert.Empty(t, rows[1].ExpectedConcepts, "invalid concepts JSON is ignored")

	f.evalRowsErr = errors.New("bad")
	_, err = loadEvaluationRows(ctx, f, "s")
	assert.EqualError(t, err, "bad")

	persistEvaluationInput(ctx, f, "s", []evaluationQARow{
		{QuestionIndex: 1, QuestionText: " Q1 ", questionID: "q-1"},
		{QuestionIndex: 2, QuestionText: "", questionID: "q-2"},
	})
	require.Len(t, f.evalInputs, 2)
	assert.Equal(t, "Q1", f.evalInputs[0][2])
	assert.Equal(t, "q-2", f.evalInputs[1][2], "blank question text falls back to the question id")
	assert.Contains(t, f.evalInputs[0][3], `"q-1"`)

	assert.Equal(t, "evaluation_input", evaluationInputFeedbackKey)
}

func TestWriteAuditLog_PersistsThroughStore(t *testing.T) {
	t.Setenv("DB_HOST", "configured-by-test")
	f := &fakeStore{}
	a := NewBackgroundActivities().withStore(f)

	require.NoError(t, a.persistAuditLog(context.Background(),
		AuditLogPayload{Action: "x", UserID: "u", Resource: "r", ResourceID: "rid"}, `{"a":1}`, "2026-01-01T00:00:00Z", "wf:run"))
	require.NotNil(t, f.auditRow)
	assert.Equal(t, repository.AuditLogRow{
		UserID: "u", Action: "x", Resource: "r", ResourceID: "rid",
		DetailsJSON: `{"a":1}`, Timestamp: "2026-01-01T00:00:00Z", IdempotencyKey: "wf:run",
	}, *f.auditRow)

	a.withStore(&fakeStore{connectErr: errors.New("down")})
	assert.EqualError(t, a.persistAuditLog(context.Background(), AuditLogPayload{}, "", "", ""), "down")

	a.withStore(&fakeStore{auditErr: errors.New("write failed")})
	assert.EqualError(t, a.persistAuditLog(context.Background(), AuditLogPayload{}, "", "", ""), "write failed")
}
