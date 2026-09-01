package workflow

import "testing"

func TestClaimAnswerSubmission_DeduplicatesAndRejectsStaleTurn(t *testing.T) {
	r := &interviewRun{state: &WorkflowState{
		Questions: []QuestionRecord{{QuestionID: "question-2", QuestionIndex: 2}},
	}}

	first := SubmitAnswerSignal{QuestionID: "question-2", SubmissionID: "answer-a"}
	if accepted, _ := r.claimAnswerSubmission(first); !accepted {
		t.Fatal("first submission must be accepted")
	}
	if accepted, status := r.claimAnswerSubmission(first); accepted || status != "duplicate" {
		t.Fatal("replayed submission must be ignored")
	}
	if accepted, _ := r.claimAnswerSubmission(SubmitAnswerSignal{
		QuestionID: "question-2-clarify-1", SubmissionID: "answer-b",
	}); !accepted {
		t.Fatal("a new answer to a soft turn on the active main question must be accepted")
	}
	if accepted, status := r.claimAnswerSubmission(SubmitAnswerSignal{
		QuestionID: "question-1", SubmissionID: "late-answer",
	}); accepted || status != "stale" {
		t.Fatal("answer for an earlier question must be rejected")
	}
}

func TestAdmitCoveredConcepts_RequiresRubricAndVerbatimEvidence(t *testing.T) {
	got := admitCoveredConcepts(
		[]string{"Redis", "Kubernetes", "trade-off"},
		[]string{"Redis", "Kubernetes", "invented skill", "trade-off"},
		"I used Redis and discussed the trade-off between cache consistency and latency.",
	)
	if len(got) != 2 || got[0] != "Redis" || got[1] != "trade-off" {
		t.Fatalf("admitted coverage=%v, want [Redis trade-off]", got)
	}
}
