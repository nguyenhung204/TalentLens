package workflow

import "testing"

func TestUpsertPendingAnswer_AppendsSoftTurns(t *testing.T) {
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
	want := "first\nclarified"
	if pending[0].AnswerText != want {
		t.Fatalf("expected aggregated answer %q, got %q", want, pending[0].AnswerText)
	}
	if pending[1].AnswerText != "second" {
		t.Fatalf("expected second answer intact, got %q", pending[1].AnswerText)
	}
}

func TestUpsertPendingAnswer_IdempotentSameSegment(t *testing.T) {
	var pending []PendingAnswer
	upsertPendingAnswer(&pending, PendingAnswer{
		QuestionID: "hr-q-1", AnswerText: "only once", QuestionIndex: 1,
	})
	upsertPendingAnswer(&pending, PendingAnswer{
		QuestionID: "hr-q-1", AnswerText: "only once", QuestionIndex: 1,
	})
	if pending[0].AnswerText != "only once" {
		t.Fatalf("duplicated segment: %q", pending[0].AnswerText)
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

func TestUpsertPendingAnswerCrossAppendCreditsPriorQuestion(t *testing.T) {
	pending := []PendingAnswer{
		{QuestionID: "hr-q-1", QuestionIndex: 1, AnswerText: "I used polymorphism."},
		{QuestionID: "hr-q-4", QuestionIndex: 4, AnswerText: "REST plus polymorphism."},
	}
	upsertPendingAnswer(&pending, PendingAnswer{
		QuestionID:    "hr-q-1",
		QuestionIndex: 1,
		AnswerText:    "[from Q4] I used polymorphism.",
	})
	if len(pending) != 2 {
		t.Fatalf("must not add a third pending row, got %d", len(pending))
	}
	if pending[0].AnswerText != "I used polymorphism.\n[from Q4] I used polymorphism." {
		t.Fatalf("expected appended credit, got %q", pending[0].AnswerText)
	}
	if pending[1].AnswerText != "REST plus polymorphism." {
		t.Fatalf("current answer must stay intact, got %q", pending[1].AnswerText)
	}
}
