package workflow

import (
	"strings"
	"time"
	"unicode"
)

const (
	DefaultMaxFollowUpDepth   = 3
	FollowUpMinRemaining      = 90 * time.Second
	FollowUpConfidenceDirect  = float32(0.85)
	FollowUpConfidenceConfirm = float32(0.60)
	MaxPendingConfirmPerTopic = 1
)

// TopicCandidate is validated follow-up evidence (not a raw ASR token).
type TopicCandidate struct {
	Topic      string  `json:"topic,omitempty"`
	Confidence float32 `json:"confidence,omitempty"`
	Evidence   string  `json:"evidence,omitempty"`
	IsExplicit bool    `json:"isExplicit,omitempty"`
	Source     string  `json:"source,omitempty"`
	Value      string  `json:"value,omitempty"` // high | medium | low
}

// FollowUpGateInput is the Temporal-owned decision payload.
type FollowUpGateInput struct {
	Action                   string
	Candidate                TopicCandidate
	AnswerText               string
	ExpectedConcepts         []string
	ConceptsCovered          []string
	ExploredTopics           []string
	FollowUpDepth            int
	MaxFollowUpDepth         int
	Remaining                time.Duration
	ClarifyCount             int
	PendingConfirmTopic      string
	PendingConfirmEvidence   string
	PendingConfirmConfidence float32
	PendingConfirmCount      int
	PendingConfirmExplicit   bool
	PendingConfirmValue      string
}

// FollowUpGateResult is the action Temporal will switch on.
type FollowUpGateResult struct {
	Action                      string
	Candidate                   TopicCandidate
	SkipEvidenceInCurrentAnswer bool
	SetPending                  bool
	ClearPending                bool
}

func clearPendingFields(r *FollowUpGateResult) {
	r.ClearPending = true
}

// classifyConfirmReply returns yes | no | vague for a pending-confirm answer.
func classifyConfirmReply(answer string) string {
	raw := strings.TrimSpace(strings.ToLower(answer))
	if raw == "" {
		return "vague"
	}
	// Strip punctuation for short replies.
	cleaned := strings.Map(func(r rune) rune {
		if unicode.IsPunct(r) {
			return -1
		}
		return r
	}, raw)
	cleaned = strings.TrimSpace(cleaned)

	vagueMarkers := []string{"không biết", "khong biet", "not sure", "maybe", "không rõ", "khong ro"}
	for _, m := range vagueMarkers {
		if strings.Contains(cleaned, m) {
			return "vague"
		}
	}

	fields := strings.Fields(cleaned)
	for _, f := range fields {
		if f == "no" || f == "nope" {
			return "no"
		}
	}
	noMarkers := []string{"không phải", "khong phai", "không", "khong", "sai"}
	for _, m := range noMarkers {
		if strings.Contains(cleaned, m) {
			return "no"
		}
	}

	yesExact := map[string]struct{}{
		"đúng": {}, "dung": {}, "yes": {}, "yeah": {}, "yep": {}, "ừ": {},
		"vâng": {}, "vang": {}, "phải": {}, "phai": {}, "ok": {}, "okay": {},
		"đúng rồi": {}, "dung roi": {}, "đúng ạ": {}, "yes it is": {},
		"that's right": {}, "thats right": {}, "đúng vậy": {}, "dung vay": {},
	}
	if _, ok := yesExact[cleaned]; ok {
		return "yes"
	}
	if len(fields) <= 3 {
		for _, f := range fields {
			if f == "đúng" || f == "dung" || f == "yes" || f == "yeah" || f == "vâng" || f == "vang" {
				return "yes"
			}
		}
	}
	return "vague"
}

func evidenceInAnswer(evidence, answer string) bool {
	e := collapseWS(strings.ToLower(evidence))
	a := collapseWS(strings.ToLower(answer))
	return e != "" && strings.Contains(a, e)
}

func collapseWS(s string) string {
	return strings.Join(strings.Fields(strings.TrimSpace(s)), " ")
}

func topicExplored(topic string, explored []string) bool {
	want := collapseWS(strings.ToLower(topic))
	if want == "" {
		return false
	}
	for _, t := range explored {
		if collapseWS(strings.ToLower(t)) == want {
			return true
		}
	}
	return false
}

func rubricExhausted(expected, covered []string) bool {
	if len(expected) == 0 {
		return false
	}
	have := map[string]struct{}{}
	for _, c := range covered {
		have[collapseWS(strings.ToLower(c))] = struct{}{}
	}
	for _, e := range expected {
		key := collapseWS(strings.ToLower(e))
		if key == "" {
			continue
		}
		if _, ok := have[key]; !ok {
			return false
		}
	}
	return true
}

func topicInExpected(topic string, expected []string) bool {
	want := collapseWS(strings.ToLower(topic))
	if want == "" {
		return false
	}
	for _, e := range expected {
		if collapseWS(strings.ToLower(e)) == want {
			return true
		}
	}
	return false
}

func followUpValueHigh(value string) bool {
	return strings.EqualFold(strings.TrimSpace(value), "high")
}

func pendingCandidate(in FollowUpGateInput) TopicCandidate {
	return TopicCandidate{
		Topic:      in.PendingConfirmTopic,
		Confidence: in.PendingConfirmConfidence,
		Evidence:   in.PendingConfirmEvidence,
		IsExplicit: in.PendingConfirmExplicit,
		Source:     "candidate_answer",
		Value:      in.PendingConfirmValue,
	}
}

// applyFollowUpGate is Temporal-owned, fail-closed. CONFIRM YES does not bypass caps.
func applyFollowUpGate(in FollowUpGateInput) FollowUpGateResult {
	maxDepth := in.MaxFollowUpDepth
	if maxDepth <= 0 {
		maxDepth = DefaultMaxFollowUpDepth
	}
	action := strings.ToLower(strings.TrimSpace(in.Action))
	candidate := in.Candidate
	skipEvidence := false

	// Pending confirm is a trust transition and must run before the
	// "no clarify after FOLLOW_UP" remap so "Đúng." can still hit FOLLOW_UP_GATE.
	if strings.TrimSpace(in.PendingConfirmTopic) != "" {
		kind := classifyConfirmReply(in.AnswerText)
		switch kind {
		case "yes":
			candidate = pendingCandidate(in)
			skipEvidence = true
			out := runFollowUpGate(in, candidate, skipEvidence, maxDepth)
			out.ClearPending = true
			return out
		case "no":
			// Discard Cilium; evaluate a NEW explicit candidate from this answer.
			cleared := in
			cleared.PendingConfirmTopic = ""
			cleared.PendingConfirmCount = 0
			out := runFollowUpGate(cleared, in.Candidate, false, maxDepth)
			out.ClearPending = true
			return out
		default:
			return FollowUpGateResult{Action: "next", ClearPending: true}
		}
	}

	if action == "clarify" && in.FollowUpDepth >= 1 {
		return FollowUpGateResult{Action: "next"}
	}
	if action != "follow_up" && action != "confirm" {
		return FollowUpGateResult{Action: action}
	}
	return runFollowUpGate(in, candidate, skipEvidence, maxDepth)
}

func runFollowUpGate(in FollowUpGateInput, candidate TopicCandidate, skipEvidence bool, maxDepth int) FollowUpGateResult {
	base := FollowUpGateResult{
		Candidate:                   candidate,
		SkipEvidenceInCurrentAnswer: skipEvidence,
	}
	if in.FollowUpDepth >= maxDepth {
		base.Action = "next"
		return base
	}
	if topicExplored(candidate.Topic, in.ExploredTopics) {
		base.Action = "next"
		return base
	}
	if in.Remaining > 0 && in.Remaining < FollowUpMinRemaining {
		base.Action = "next"
		return base
	}
	if strings.TrimSpace(candidate.Topic) == "" {
		base.Action = "next"
		return base
	}
	if !skipEvidence && !evidenceInAnswer(candidate.Evidence, in.AnswerText) {
		base.Action = "next"
		return base
	}
	if !candidate.IsExplicit {
		base.Action = "next"
		return base
	}
	if topicInExpected(candidate.Topic, in.ExpectedConcepts) {
		if in.FollowUpDepth == 0 && in.ClarifyCount < 2 {
			base.Action = "clarify"
			return base
		}
		base.Action = "next"
		return base
	}
	// An off-rubric tangent is allowed only when the router explicitly marks it
	// high value. This retains a human conversational detour without allowing
	// every named technology to pull the interview away from its topic plan.
	// When the current topic has an explicit rubric, an off-rubric detour
	// must prove high value before it can consume a follow-up turn.  Interviews
	// without an explicit rubric keep the existing conversational behaviour.
	if len(in.ExpectedConcepts) > 0 && !followUpValueHigh(candidate.Value) {
		base.Action = "next"
		return base
	}
	conf := candidate.Confidence
	if conf < FollowUpConfidenceConfirm {
		base.Action = "next"
		return base
	}
	// Confirm-yes is a trust transition: do not re-enter the CONFIRM band
	// (pending 0.70 + "Đúng." must become FOLLOW_UP, not another confirm).
	if !skipEvidence && conf < FollowUpConfidenceDirect {
		if in.PendingConfirmCount >= MaxPendingConfirmPerTopic {
			base.Action = "next"
			return base
		}
		base.Action = "confirm"
		base.SetPending = true
		return base
	}
	if rubricExhausted(in.ExpectedConcepts, in.ConceptsCovered) && !followUpValueHigh(candidate.Value) {
		base.Action = "next"
		return base
	}
	base.Action = "follow_up"
	return base
}

// confirmFallbackSpoken / followUpFallbackSpoken use a placeholder in the
// SESSION language when the topic is unknown (never Vietnamese in EN).
func confirmFallbackSpoken(lang, topic string) string {
	t := strings.TrimSpace(topic)
	if lang == "vi" {
		if t == "" {
			return "Tôi nghe bạn nhắc đến một điểm, bạn có thể nói lại giúp tôi được không?"
		}
		return "Tôi nghe bạn nhắc đến " + t + ", đúng không?"
	}
	if t == "" {
		return "I think I heard you mention something — could you say it again?"
	}
	return "I heard you mention " + t + " — is that right?"
}

func followUpFallbackSpoken(lang, topic string) string {
	t := strings.TrimSpace(topic)
	if lang == "vi" {
		if t == "" {
			t = "điểm đó"
		}
		return "Bạn có thể nói rõ hơn về " + t + " được không?"
	}
	if t == "" {
		t = "that"
	}
	return "Could you tell me a bit more about " + t + "?"
}

func overlapHitAdmitted(hit OverlapHit) bool {
	return hit.IsExplicit && hit.Confidence >= FollowUpConfidenceDirect
}

func mergeUniqueFold(dst, add []string) []string {
	seen := make(map[string]struct{}, len(dst)+len(add))
	out := make([]string, 0, len(dst)+len(add))
	for _, src := range [][]string{dst, add} {
		for _, x := range src {
			key := collapseWS(strings.ToLower(x))
			if key == "" {
				continue
			}
			if _, ok := seen[key]; ok {
				continue
			}
			seen[key] = struct{}{}
			out = append(out, strings.TrimSpace(x))
		}
	}
	return out
}

func (s *WorkflowState) clearPendingConfirm() {
	if s == nil {
		return
	}
	s.PendingConfirmTopic = ""
	s.PendingConfirmEvidence = ""
	s.PendingConfirmConfidence = 0
	s.PendingConfirmCount = 0
	s.PendingConfirmExplicit = false
	s.PendingConfirmValue = ""
}

func (s *WorkflowState) resetFollowUpOnNext() {
	if s == nil {
		return
	}
	s.FollowUpDepth = 0
	s.ExploredTopics = nil
	s.ConceptsCovered = nil
	s.LastFollowUpTopic = ""
	s.clearPendingConfirm()
}

func (s *WorkflowState) applyPendingFlags(gate FollowUpGateResult) {
	if s == nil {
		return
	}
	if gate.ClearPending {
		s.clearPendingConfirm()
	}
	if gate.SetPending {
		s.PendingConfirmTopic = gate.Candidate.Topic
		s.PendingConfirmEvidence = gate.Candidate.Evidence
		s.PendingConfirmConfidence = gate.Candidate.Confidence
		s.PendingConfirmExplicit = gate.Candidate.IsExplicit
		s.PendingConfirmValue = gate.Candidate.Value
		s.PendingConfirmCount = MaxPendingConfirmPerTopic
	}
}
