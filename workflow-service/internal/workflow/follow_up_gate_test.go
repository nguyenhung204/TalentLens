package workflow

import (
	"testing"
	"time"
)

func testCandidate(topic string, conf float32, evidence string, explicit bool, value string) TopicCandidate {
	return TopicCandidate{
		Topic:      topic,
		Confidence: conf,
		Evidence:   evidence,
		IsExplicit: explicit,
		Source:     "candidate_answer",
		Value:      value,
	}
}

func TestApplyFollowUpGate_ConfidenceBands(t *testing.T) {
	t.Parallel()
	base := FollowUpGateInput{
		Action:           "follow_up",
		AnswerText:       "Em dùng Kubernetes với Cilium cho network policy.",
		Remaining:        10 * time.Minute,
		MaxFollowUpDepth: DefaultMaxFollowUpDepth,
	}

	low := applyFollowUpGate(FollowUpGateInput{
		Action:     "follow_up",
		AnswerText: base.AnswerText,
		Remaining:  base.Remaining,
		Candidate:  testCandidate("Cilium", 0.32, "Cilium", true, "high"),
	})
	if low.Action != "next" {
		t.Fatalf("conf 0.32: got %q want next", low.Action)
	}

	mid := applyFollowUpGate(FollowUpGateInput{
		Action:     "follow_up",
		AnswerText: "Em dùng li um cho network policy.",
		Remaining:  base.Remaining,
		Candidate:  testCandidate("Cilium", 0.70, "li um", true, "high"),
	})
	if mid.Action != "confirm" || !mid.SetPending {
		t.Fatalf("conf 0.70: got action=%q setPending=%v want confirm", mid.Action, mid.SetPending)
	}
	if mid.Candidate.Evidence != "li um" {
		t.Fatalf("confirm evidence=%q", mid.Candidate.Evidence)
	}

	high := applyFollowUpGate(FollowUpGateInput{
		Action:     "follow_up",
		AnswerText: base.AnswerText,
		Remaining:  base.Remaining,
		Candidate:  testCandidate("Cilium", 0.94, "Cilium", true, "high"),
	})
	if high.Action != "follow_up" {
		t.Fatalf("conf 0.94: got %q want follow_up", high.Action)
	}
}

func TestApplyFollowUpGate_ConfirmYesUsesPendingEvidence(t *testing.T) {
	t.Parallel()
	out := applyFollowUpGate(FollowUpGateInput{
		Action:                   "follow_up",
		AnswerText:               "Đúng.",
		Remaining:                10 * time.Minute,
		PendingConfirmTopic:      "Cilium",
		PendingConfirmEvidence:   "li um",
		PendingConfirmConfidence: 0.70,
		PendingConfirmCount:      1,
		PendingConfirmExplicit:   true,
		PendingConfirmValue:      "high",
		Candidate:                testCandidate("Cilium", 0.70, "Cilium", true, "high"),
	})
	if out.Action != "follow_up" {
		t.Fatalf("confirm-yes: got %q want follow_up", out.Action)
	}
	if !out.SkipEvidenceInCurrentAnswer {
		t.Fatal("confirm-yes must skip evidence-in-A2")
	}
	if out.Candidate.Evidence != "li um" {
		t.Fatalf("pending evidence lost: %q", out.Candidate.Evidence)
	}
	if out.Candidate.Topic != "Cilium" {
		t.Fatalf("pending topic lost: %q", out.Candidate.Topic)
	}
	if !out.ClearPending {
		t.Fatal("confirm-yes should clear pending before FOLLOW_UP")
	}
	if out.SetPending {
		t.Fatal("confirm-yes must not re-enter CONFIRM")
	}
}

func TestApplyFollowUpGate_ConfirmYesAtMaxDepthGoesNext(t *testing.T) {
	t.Parallel()
	out := applyFollowUpGate(FollowUpGateInput{
		Action:                   "follow_up",
		AnswerText:               "Đúng.",
		FollowUpDepth:            DefaultMaxFollowUpDepth,
		MaxFollowUpDepth:         DefaultMaxFollowUpDepth,
		Remaining:                10 * time.Minute,
		PendingConfirmTopic:      "Cilium",
		PendingConfirmEvidence:   "li um",
		PendingConfirmConfidence: 0.70,
		PendingConfirmCount:      1,
		PendingConfirmExplicit:   true,
		PendingConfirmValue:      "high",
	})
	if out.Action != "next" {
		t.Fatalf("depth=max + yes: got %q want next", out.Action)
	}
}

func TestApplyFollowUpGate_ConfirmNoEvaluatesNewCandidate(t *testing.T) {
	t.Parallel()
	out := applyFollowUpGate(FollowUpGateInput{
		Action:                   "follow_up",
		AnswerText:               "Không, em nói Selenium.",
		Remaining:                10 * time.Minute,
		PendingConfirmTopic:      "Cilium",
		PendingConfirmEvidence:   "li um",
		PendingConfirmConfidence: 0.70,
		PendingConfirmCount:      1,
		PendingConfirmExplicit:   true,
		Candidate:                testCandidate("Selenium", 0.94, "Selenium", true, "medium"),
	})
	if out.Action != "follow_up" {
		t.Fatalf("confirm-no new explicit: got %q want follow_up", out.Action)
	}
	if out.Candidate.Topic != "Selenium" {
		t.Fatalf("topic=%q want Selenium", out.Candidate.Topic)
	}
	if !out.ClearPending {
		t.Fatal("confirm-no should discard pending Cilium")
	}
}

func TestApplyFollowUpGate_ConfirmLoopPerTopic(t *testing.T) {
	t.Parallel()
	vague := applyFollowUpGate(FollowUpGateInput{
		Action:                   "confirm",
		AnswerText:               "ờ không biết nữa",
		Remaining:                10 * time.Minute,
		PendingConfirmTopic:      "Cilium",
		PendingConfirmEvidence:   "li um",
		PendingConfirmConfidence: 0.70,
		PendingConfirmCount:      1,
		PendingConfirmExplicit:   true,
	})
	if vague.Action != "next" {
		t.Fatalf("vague pending: got %q want next", vague.Action)
	}
	if !vague.ClearPending {
		t.Fatal("vague should clear pending")
	}

	istio := applyFollowUpGate(FollowUpGateInput{
		Action:     "confirm",
		AnswerText: "Em có đụng Istio một chút.",
		Remaining:  10 * time.Minute,
		Candidate:  testCandidate("Istio", 0.70, "Istio", true, "medium"),
	})
	if istio.Action != "confirm" || !istio.SetPending {
		t.Fatalf("new topic after discard: got %q setPending=%v want confirm", istio.Action, istio.SetPending)
	}

	reCilium := applyFollowUpGate(FollowUpGateInput{
		Action:              "confirm",
		AnswerText:          "Em dùng li um.",
		Remaining:           10 * time.Minute,
		PendingConfirmCount: MaxPendingConfirmPerTopic,
		Candidate:           testCandidate("Cilium", 0.70, "li um", true, "high"),
	})
	if reCilium.Action != "next" {
		t.Fatalf("same-topic confirm already used: got %q want next", reCilium.Action)
	}
}

func TestApplyFollowUpGate_ConfirmDenyDoesNotExplore(t *testing.T) {
	t.Parallel()
	out := applyFollowUpGate(FollowUpGateInput{
		Action:                   "confirm",
		AnswerText:               "Không.",
		Remaining:                10 * time.Minute,
		FollowUpDepth:            0,
		PendingConfirmTopic:      "Cilium",
		PendingConfirmEvidence:   "li um",
		PendingConfirmConfidence: 0.70,
		PendingConfirmCount:      1,
		PendingConfirmExplicit:   true,
		Candidate:                TopicCandidate{},
	})
	if out.Action != "next" {
		t.Fatalf("deny with no new candidate: got %q want next", out.Action)
	}
	if !out.ClearPending {
		t.Fatal("deny should clear pending")
	}
	if out.SetPending {
		t.Fatal("deny should not set pending")
	}
}

func TestApplyFollowUpGate_SoftQuestionEmptyExpected(t *testing.T) {
	t.Parallel()
	out := applyFollowUpGate(FollowUpGateInput{
		Action:           "follow_up",
		AnswerText:       "Em dùng Kubernetes với Cilium.",
		ExpectedConcepts: nil,
		Remaining:        10 * time.Minute,
		Candidate:        testCandidate("Cilium", 0.94, "Cilium", true, "high"),
	})
	if out.Action != "follow_up" {
		t.Fatalf("empty expected_concepts: got %q want follow_up", out.Action)
	}
}

func TestApplyFollowUpGate_OffRubricMediumValueDoesNotDerailTopicPlan(t *testing.T) {
	t.Parallel()
	out := applyFollowUpGate(FollowUpGateInput{
		Action:           "follow_up",
		AnswerText:       "I used Cilium for network policies.",
		ExpectedConcepts: []string{"pods", "services"},
		Remaining:        10 * time.Minute,
		Candidate:        testCandidate("Cilium", 0.94, "Cilium", true, "medium"),
	})
	if out.Action != "next" {
		t.Fatalf("medium-value off-rubric detour: got %q want next", out.Action)
	}
}

func TestApplyFollowUpGate_NoTreeAfterFollowUp(t *testing.T) {
	t.Parallel()
	out := applyFollowUpGate(FollowUpGateInput{
		Action:        "clarify",
		FollowUpDepth: 1,
		AnswerText:    "Cilium handles kube-proxy replacement.",
		Remaining:     10 * time.Minute,
	})
	if out.Action != "next" {
		t.Fatalf("clarify after follow_up: got %q want next", out.Action)
	}
}

func TestApplyFollowUpGate_InferredAndMismatchedEvidence(t *testing.T) {
	t.Parallel()
	inferred := applyFollowUpGate(FollowUpGateInput{
		Action:     "follow_up",
		AnswerText: "Em dùng Docker.",
		Remaining:  10 * time.Minute,
		Candidate:  testCandidate("Docker networking", 0.9, "Docker", false, "high"),
	})
	if inferred.Action != "next" {
		t.Fatalf("inferred: got %q want next", inferred.Action)
	}

	mismatch := applyFollowUpGate(FollowUpGateInput{
		Action:     "follow_up",
		AnswerText: "Em dùng Docker.",
		Remaining:  10 * time.Minute,
		Candidate:  testCandidate("Cilium", 0.94, "Cilium", true, "high"),
	})
	if mismatch.Action != "next" {
		t.Fatalf("evidence not in A1: got %q want next", mismatch.Action)
	}
}

func TestApplyFollowUpGate_RubricExhausted(t *testing.T) {
	t.Parallel()
	expected := []string{"pods", "services"}
	covered := []string{"pods", "services"}
	medium := applyFollowUpGate(FollowUpGateInput{
		Action:           "follow_up",
		AnswerText:       "Em dùng Cilium.",
		ExpectedConcepts: expected,
		ConceptsCovered:  covered,
		Remaining:        10 * time.Minute,
		Candidate:        testCandidate("Cilium", 0.94, "Cilium", true, "medium"),
	})
	if medium.Action != "next" {
		t.Fatalf("exhausted medium: got %q want next", medium.Action)
	}
	high := applyFollowUpGate(FollowUpGateInput{
		Action:           "follow_up",
		AnswerText:       "Em dùng Cilium.",
		ExpectedConcepts: expected,
		ConceptsCovered:  covered,
		Remaining:        10 * time.Minute,
		Candidate:        testCandidate("Cilium", 0.94, "Cilium", true, "high"),
	})
	if high.Action != "follow_up" {
		t.Fatalf("exhausted high: got %q want follow_up", high.Action)
	}
}

func TestClassifyConfirmReply(t *testing.T) {
	t.Parallel()
	cases := map[string]string{
		"Đúng.":                   "yes",
		"Yes":                     "yes",
		"Không, em nói Selenium.": "no",
		"ờ không biết nữa":        "vague",
		"":                        "vague",
	}
	for in, want := range cases {
		if got := classifyConfirmReply(in); got != want {
			t.Fatalf("classifyConfirmReply(%q)=%q want %q", in, got, want)
		}
	}
}

func TestOverlapHitAdmitted(t *testing.T) {
	t.Parallel()
	if overlapHitAdmitted(OverlapHit{Confidence: 0.4, IsExplicit: true, Excerpt: "x"}) {
		t.Fatal("low conf must not admit")
	}
	if overlapHitAdmitted(OverlapHit{Confidence: 0.94, IsExplicit: false, Excerpt: "x"}) {
		t.Fatal("inferred must not admit")
	}
	if !overlapHitAdmitted(OverlapHit{Confidence: 0.85, IsExplicit: true, Excerpt: "x"}) {
		t.Fatal("explicit 0.85 should admit")
	}
}
