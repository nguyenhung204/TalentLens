package workflow

import "testing"

func TestBuildPreviousTopicsCapsAndSkipsCurrent(t *testing.T) {
	t.Parallel()
	state := &WorkflowState{
		Questions: []QuestionRecord{
			{QuestionID: "hr-q-1", QuestionIndex: 1, QuestionText: "OOP?", ExpectedConcepts: []string{"class"}},
			{QuestionID: "hr-q-2", QuestionIndex: 2, QuestionText: "REST?", ExpectedConcepts: []string{"http"}},
			{QuestionID: "hr-q-3", QuestionIndex: 3, QuestionText: "K8s?"},
			{QuestionID: "hr-q-4", QuestionIndex: 4, QuestionText: "SQL?"},
			{QuestionID: "hr-q-5", QuestionIndex: 5, QuestionText: "Now?"},
			{QuestionID: "hr-q-6", QuestionIndex: 6, QuestionText: "Live?"},
		},
		PendingAnswers: []PendingAnswer{
			{QuestionID: "hr-q-1", QuestionIndex: 1, AnswerText: stringsRepeat("a", 400)},
		},
	}
	got := buildPreviousTopics(state, 6)
	if len(got) != 4 {
		t.Fatalf("cap 4, got %d", len(got))
	}
	if got[0].QuestionIndex != 2 {
		t.Fatalf("should drop oldest when over cap, first=%d", got[0].QuestionIndex)
	}
	if got[len(got)-1].QuestionIndex != 5 {
		t.Fatalf("last should be Q5, got %d", got[len(got)-1].QuestionIndex)
	}
	for _, topic := range got {
		if topic.QuestionIndex == 6 {
			t.Fatal("must not include current index")
		}
	}
	q1 := buildPreviousTopics(state, 2)
	if len(q1) != 1 || q1[0].QuestionIndex != 1 {
		t.Fatalf("expected only Q1 before current=2, got %+v", q1)
	}
	if len(q1[0].AnswerSoFar) > answerSoFarCharCap+3 {
		t.Fatalf("answer_so_far not truncated: %d", len(q1[0].AnswerSoFar))
	}
}

func stringsRepeat(s string, n int) string {
	out := make([]byte, 0, n)
	for i := 0; i < n; i++ {
		out = append(out, s...)
	}
	return string(out)
}
