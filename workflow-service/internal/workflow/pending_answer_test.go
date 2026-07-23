package workflow

import "testing"

func TestUpsertPendingAnswer_KeepsLatestPerQuestion(t *testing.T) {
	var pending []PendingAnswer
	upsertPendingAnswer(&pending, PendingAnswer{
		QuestionID: "hr-q-1", AnswerText: "first", QuestionIndex: 1,
	})
	upsertPendingAnswer(&pending, PendingAnswer{
		QuestionID: "hr-q-1", AnswerText: "clarified", QuestionIndex: 1,
	})
	upsertPendingAnswer(&pending, PendingAnswer{
		QuestionID: "hr-q-2", AnswerText: "second", QuestionIndex: 2,
	})
	if len(pending) != 2 {
		t.Fatalf("len=%d want 2", len(pending))
	}
	if pending[0].AnswerText != "clarified" {
		t.Fatalf("expected latest answer, got %q", pending[0].AnswerText)
	}
}

func TestAttachAnswersToQuestions(t *testing.T) {
	questions := []QuestionRecord{
		{QuestionID: "hr-q-1", QuestionText: "Why IT?"},
		{QuestionID: "hr-q-2", QuestionText: "Goals?"},
	}
	evals := []EvaluationRecord{
		{QuestionID: "hr-q-1", AnswerText: "Because I enjoy building products."},
	}
	out := attachAnswersToQuestions(questions, evals)
	if out[0].AnswerText != "Because I enjoy building products." {
		t.Fatalf("answer not attached: %+v", out[0])
	}
	if out[0].Text != "Why IT?" {
		t.Fatalf("text alias empty: %q", out[0].Text)
	}
	if out[1].AnswerText != "" {
		t.Fatalf("unexpected answer on q2: %q", out[1].AnswerText)
	}
}
