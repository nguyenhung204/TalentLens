package workflow

import (
	"encoding/json"
	"os"
	"reflect"
	"strconv"
	"testing"
	"time"

	pb "github.com/ai-interview/generated"
)

type goldenTurn struct {
	QuestionIndex         int              `json:"questionIndex"`
	QuestionID            string           `json:"questionId"`
	QuestionText          string           `json:"questionText"`
	AnswerText            string           `json:"answerText"`
	ExpectedConcepts      []string         `json:"expectedConcepts"`
	ExpectedAnswer        string           `json:"expectedAnswer"`
	Exchanges             []AnswerExchange `json:"exchanges"`
	LowConfidenceSegments []string         `json:"lowConfidenceSegments"`
	AnswerCorrected       bool             `json:"answerCorrected"`
}

type goldenFixture struct {
	ExpectedAnswers map[string]string `json:"expectedAnswers"`
	Rows            []evaluationQARow `json:"rows"`
	ExpectedTurns   []goldenTurn      `json:"expectedTurns"`
}

func loadGolden(t *testing.T) goldenFixture {
	t.Helper()
	raw, err := os.ReadFile("testdata/evaluation_input_golden.json")
	if err != nil {
		t.Fatal(err)
	}
	var fx goldenFixture
	if err := json.Unmarshal(raw, &fx); err != nil {
		t.Fatal(err)
	}
	return fx
}

func toGolden(turns []*pb.SessionEvaluationTurn) []goldenTurn {
	out := make([]goldenTurn, 0, len(turns))
	for _, t := range turns {
		exchanges := []AnswerExchange{}
		for _, ex := range t.GetExchanges() {
			exchanges = append(exchanges, AnswerExchange{Kind: ex.GetKind(), Prompt: ex.GetPrompt(), Answer: ex.GetAnswer()})
		}
		out = append(out, goldenTurn{
			QuestionIndex:         int(t.GetQuestionIndex()),
			QuestionID:            t.GetQuestionId(),
			QuestionText:          t.GetQuestionText(),
			AnswerText:            t.GetAnswerText(),
			ExpectedConcepts:      append([]string{}, t.GetExpectedConcepts()...),
			ExpectedAnswer:        t.GetExpectedAnswer(),
			Exchanges:             exchanges,
			LowConfidenceSegments: append([]string{}, t.GetLowConfidenceSegments()...),
			AnswerCorrected:       t.GetAnswerCorrected(),
		})
	}
	return out
}

func goldenExpected(fx goldenFixture) map[int]string {
	out := map[int]string{}
	for k, v := range fx.ExpectedAnswers {
		idx, _ := strconv.Atoi(k)
		out[idx] = v
	}
	return out
}

// The same fixture is asserted by api-gateway report-reevaluation.service.spec.ts:
// a re-evaluation reading interview_qa sends exactly what closeout sent.
func TestEvaluationInputGolden_RowsToTurns(t *testing.T) {
	fx := loadGolden(t)
	rows := mergeEvaluationRows(nil, fx.Rows)
	got := toGolden(buildSessionEvaluationTurns(rows, goldenExpected(fx)))
	if !reflect.DeepEqual(got, fx.ExpectedTurns) {
		gotJSON, _ := json.MarshalIndent(got, "", "  ")
		t.Fatalf("turns differ from golden:\n%s", gotJSON)
	}
}

// Closeout merges the workflow's turns onto the rows, persists the merge, and
// a re-evaluation later reads the persisted rows: both must build the same request.
func TestEvaluationInput_CloseoutEqualsReEvaluation(t *testing.T) {
	workflowTurns := []SessionEvaluationTurn{
		{
			QuestionIndex: 1, QuestionID: "q-bank-1", QuestionText: "live text (ignored: DB has one)",
			AnswerText: "live answer (ignored: DB has offline text)",
			Exchanges: []AnswerExchange{
				{Kind: "main", Answer: "Em dùng message queue."},
				{Kind: "follow_up", Prompt: "Nếu consumer bị chết giữa chừng thì sao?", Answer: "Nếu consumer chết thì message được gửi lại nhờ outbox pattern."},
			},
		},
		{QuestionIndex: 4, QuestionID: "q-bank-4", QuestionText: "Câu hỏi bị bỏ qua?"},
	}
	dbRows := []evaluationQARow{
		{
			QuestionIndex: 1, QuestionText: "Bạn đảm bảo dữ liệu nhất quán thế nào?",
			AnswerText:       "Em dùng message queue.\nNếu consumer chết thì message được gửi lại nhờ outbox pattern.",
			ExpectedConcepts: []string{"outbox pattern"},
			Feedback:         json.RawMessage(`{"stt":{"segments":[{"text":"outbox pattern","lowConfidence":true}]}}`),
		},
	}
	expected := map[int]string{1: "outbox"}

	merged := mergeEvaluationRows(workflowTurns, dbRows)
	closeout := toGolden(buildSessionEvaluationTurns(merged, expected))

	// Simulate persistEvaluationInput + the gateway reading interview_qa back.
	persisted := make([]evaluationQARow, 0, len(merged))
	for _, row := range merged {
		fb := map[string]any{}
		_ = json.Unmarshal(row.Feedback, &fb)
		fb[evaluationInputFeedbackKey] = evaluationInputFeedback{QuestionID: row.questionID, Exchanges: row.exchanges}
		raw, _ := json.Marshal(fb)
		persisted = append(persisted, evaluationQARow{
			QuestionIndex: row.QuestionIndex, QuestionText: row.QuestionText, AnswerText: row.AnswerText,
			ExpectedConcepts: row.ExpectedConcepts, Feedback: raw, Corrected: row.Corrected,
		})
	}
	reEvaluation := toGolden(buildSessionEvaluationTurns(mergeEvaluationRows(nil, persisted), expected))
	if !reflect.DeepEqual(closeout, reEvaluation) {
		t.Fatalf("closeout != re-evaluation\ncloseout=%+v\nreeval=%+v", closeout, reEvaluation)
	}
	if closeout[0].QuestionText != "Bạn đảm bảo dữ liệu nhất quán thế nào?" || closeout[0].AnswerText != dbRows[0].AnswerText {
		t.Fatalf("database text must win: %+v", closeout[0])
	}
	if len(closeout[0].Exchanges) != 2 || closeout[0].Exchanges[1].Prompt == "" {
		t.Fatalf("follow-up prompt lost: %+v", closeout[0].Exchanges)
	}
	if len(closeout) != 2 || closeout[1].QuestionIndex != 4 || closeout[1].AnswerText != "" {
		t.Fatalf("skipped question must be present and unanswered: %+v", closeout)
	}
}

func TestBuildEvaluationTurns_IncludesSkippedQuestionsInOrder(t *testing.T) {
	state := &WorkflowState{
		Questions: []QuestionRecord{
			{QuestionID: "greet", Topic: "greeting", QuestionIndex: 0},
			{QuestionID: "q1", QuestionText: "Q one", Topic: "system design", QuestionIndex: 1, ExpectedConcepts: []string{"a"}},
			{QuestionID: "q2", QuestionText: "Q two", Topic: "databases", QuestionIndex: 2, ExpectedConcepts: []string{"b"}},
			{QuestionID: "q3", Text: "Q three", Topic: "testing", QuestionIndex: 3},
		},
		PendingAnswers: []PendingAnswer{
			{QuestionID: "q3", QuestionText: "Q three", AnswerText: "answer three", QuestionIndex: 3},
			{QuestionID: "q1", QuestionText: "Q one", AnswerText: "answer one", QuestionIndex: 1,
				Exchanges: []AnswerExchange{{Kind: "main", Answer: "answer one"}}},
		},
	}
	turns := buildEvaluationTurns(state)
	if len(turns) != 3 {
		t.Fatalf("want 3 turns, got %+v", turns)
	}
	for i, want := range []int{1, 2, 3} {
		if turns[i].QuestionIndex != want {
			t.Fatalf("order: %+v", turns)
		}
	}
	if turns[1].AnswerText != "" || turns[1].QuestionText != "Q two" || turns[1].ExpectedConcepts[0] != "b" {
		t.Fatalf("skipped Q2 wrong: %+v", turns[1])
	}
	if len(turns[0].Exchanges) != 1 || turns[0].ExpectedConcepts[0] != "a" {
		t.Fatalf("Q1 lost exchanges/concepts: %+v", turns[0])
	}
}

func TestRecordPendingAnswer_TagsSoftTurnPrompt(t *testing.T) {
	r := &interviewRun{state: &WorkflowState{
		QuestionIndex: 1,
		Questions:     []QuestionRecord{{QuestionID: "q1", QuestionText: "Main?", QuestionIndex: 1}},
	}}
	r.recordPendingAnswer(SubmitAnswerSignal{QuestionID: "q1", AnswerText: "first reply"}, "Main?")
	r.trackSoftPrompt("q1", "follow_up", " What if it fails? ")
	r.recordPendingAnswer(SubmitAnswerSignal{QuestionID: "q1", AnswerText: "it retries"}, "Main?")
	r.trackSoftPrompt("q1", "meta", "Sure, repeating.")
	r.recordPendingAnswer(SubmitAnswerSignal{QuestionID: "q1", AnswerText: "and logs"}, "Main?")

	got := r.state.PendingAnswers[0].Exchanges
	want := []AnswerExchange{
		{Kind: "main", Answer: "first reply"},
		{Kind: "follow_up", Prompt: "What if it fails?", Answer: "it retries"},
		{Kind: "follow_up", Prompt: "What if it fails?", Answer: "and logs"},
	}
	if !reflect.DeepEqual(got, want) {
		t.Fatalf("exchanges=%+v", got)
	}
	if r.state.PendingAnswers[0].AnswerText != "first reply\nit retries\nand logs" {
		t.Fatalf("answer text aggregation changed: %q", r.state.PendingAnswers[0].AnswerText)
	}

	// Advancing clears the soft prompt; a new main question's reply is "main".
	r.trackSoftPrompt("q1", "next", "")
	r.state.Questions = append(r.state.Questions, QuestionRecord{QuestionID: "q2", QuestionIndex: 2})
	r.state.QuestionIndex = 2
	r.recordPendingAnswer(SubmitAnswerSignal{QuestionID: "q2", AnswerText: "second"}, "Q2?")
	if ex := r.state.PendingAnswers[1].Exchanges; len(ex) != 1 || ex[0].Kind != "main" {
		t.Fatalf("q2 exchange=%+v", ex)
	}
}

func TestAppendExchanges_SkipsEmptyAndRepeat(t *testing.T) {
	got := appendExchanges(nil, []AnswerExchange{
		{Kind: "main", Answer: " a "}, {Kind: "main", Answer: "a"}, {Kind: "clarify", Prompt: "p", Answer: " "},
	})
	if len(got) != 1 || got[0].Answer != "a" {
		t.Fatalf("got %+v", got)
	}
}

// Fallback (per-question) path must score the same asked set as the holistic
// pass: unanswered main questions join the summary as 0.
func TestUnansweredEvaluationRecords_ScoresSkippedMainQuestionsZero(t *testing.T) {
	state := &WorkflowState{
		Questions: []QuestionRecord{
			{QuestionID: "greet", Topic: "greeting", QuestionIndex: 0},
			{QuestionID: "q1", QuestionText: "Q one", Topic: "system design", QuestionIndex: 1},
			{QuestionID: "q2", QuestionText: "Q two", Topic: "databases", QuestionIndex: 2},
			{QuestionID: "", QuestionText: "Q three", Topic: "testing", QuestionIndex: 3},
			{QuestionID: "fu", QuestionText: "Follow?", Topic: "follow_up", QuestionIndex: 4},
		},
		PendingAnswers: []PendingAnswer{
			{QuestionID: "q1", QuestionText: "Q one", AnswerText: "answer one", QuestionIndex: 1},
		},
	}
	at := time.Date(2026, 10, 18, 0, 0, 0, 0, time.UTC)
	got := unansweredEvaluationRecords(state, at)
	if len(got) != 2 {
		t.Fatalf("want 2 unanswered records, got %+v", got)
	}
	if got[0].QuestionID != "q2" || got[0].QuestionIndex != 2 || got[0].Score != 0 || got[0].AnswerText != "" {
		t.Fatalf("Q2 record wrong: %+v", got[0])
	}
	if got[1].QuestionID != "hr-q-3" || got[1].ExpectedAnswerFit != "no_match" || !got[1].EvaluatedAt.Equal(at) {
		t.Fatalf("Q3 record wrong: %+v", got[1])
	}
}

// No answers at all: every asked main question is a 0 record, so the summary
// formula yields 0 instead of keeping a model-invented score.
func TestUnansweredEvaluationRecords_NoAnswers(t *testing.T) {
	state := &WorkflowState{
		Questions: []QuestionRecord{
			{QuestionID: "q1", QuestionText: "Q one", Topic: "go", QuestionIndex: 1},
			{QuestionID: "q2", QuestionText: "Q two", Topic: "sql", QuestionIndex: 2},
		},
	}
	if got := unansweredEvaluationRecords(state, time.Time{}); len(got) != 2 {
		t.Fatalf("want 2 zero records, got %+v", got)
	}
	if got := unansweredEvaluationRecords(&WorkflowState{}, time.Time{}); len(got) != 0 {
		t.Fatalf("no asked questions must yield nothing, got %+v", got)
	}
}
