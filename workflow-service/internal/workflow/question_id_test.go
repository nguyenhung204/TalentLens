package workflow

import "testing"

func TestIndexByQuestionID(t *testing.T) {
	t.Parallel()

	state := &WorkflowState{
		QuestionIndex: 4,
		Questions: []QuestionRecord{
			{QuestionID: "hr-q-1", QuestionIndex: 1, QuestionText: "OOP?"},
			{QuestionID: "hr-q-2", QuestionIndex: 2, QuestionText: "REST?"},
			{QuestionID: "abc-uuid-q3", QuestionIndex: 3, QuestionText: "K8s?"},
		},
		PendingAnswers: []PendingAnswer{
			{QuestionID: "hr-q-1", QuestionIndex: 1},
			{QuestionID: "pending-only", QuestionIndex: 5},
		},
	}

	cases := []struct {
		name string
		id   string
		want int
	}{
		{name: "hr-q-N", id: "hr-q-2", want: 2},
		{name: "soft encourage", id: "hr-q-1-encourage-1", want: 1},
		{name: "soft clarify", id: "hr-q-2-clarify-2", want: 2},
		{name: "soft redirect", id: "hr-q-1-redirect-1", want: 1},
		{name: "soft followup", id: "hr-q-2-followup-1", want: 2},
		{name: "soft confirm", id: "hr-q-1-confirm-1", want: 1},
		{name: "record by uuid", id: "abc-uuid-q3", want: 3},
		{name: "pending only id", id: "pending-only", want: 5},
		{name: "unknown uuid", id: "11111111-2222-3333-4444-555555555555", want: 0},
		{name: "empty", id: "", want: 0},
		{name: "whitespace", id: "  ", want: 0},
	}

	for _, tc := range cases {
		tc := tc
		t.Run(tc.name, func(t *testing.T) {
			t.Parallel()
			got := IndexByQuestionID(state, tc.id)
			if got != tc.want {
				t.Fatalf("IndexByQuestionID(%q) = %d, want %d", tc.id, got, tc.want)
			}
		})
	}

	if got := IndexByQuestionID(nil, "hr-q-1"); got != 0 {
		t.Fatalf("nil state: got %d", got)
	}
}

func TestGetQuestionTextResolvesSoftTurnAndIndex(t *testing.T) {
	t.Parallel()
	state := &WorkflowState{
		Questions: []QuestionRecord{
			{QuestionID: "hr-q-1", QuestionIndex: 1, QuestionText: "What is OOP?"},
		},
	}
	if got := getQuestionText(state, "hr-q-1-redirect-1"); got != "What is OOP?" {
		t.Fatalf("soft-turn miss: %q", got)
	}
	if got := getQuestionText(state, "hr-q-1"); got != "What is OOP?" {
		t.Fatalf("direct miss: %q", got)
	}
}
