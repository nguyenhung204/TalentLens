package workflow

import (
	"fmt"
	"hash/fnv"
	"regexp"
	"strings"
	"time"

	"go.temporal.io/sdk/workflow"
)

// voiceIntentFastPathChange answers spoken "repeat the question" / "give me a
// moment" requests deterministically, without calling RouteNextTurn. Older
// executions keep sending such utterances through the LLM router.
const voiceIntentFastPathChange = "voice-intent-fast-path"

// voiceIntentContextChange also recognises a repeat/hold request that reached
// the workflow only as the conversational context of a no_answer turn (the
// gateway holds a short weak final back, so AnswerText is empty). Older
// executions keep sending such turns through the silence ladder / router.
const voiceIntentContextChange = "voice-intent-context"

const (
	// maxRepeatPerQuestion verbatim replays per main question; the next
	// request gets one short summary, after which the LLM router (and its meta
	// cap) takes over so a candidate cannot stall indefinitely.
	maxRepeatPerQuestion = 3
	// maxHoldPerQuestion "give me a moment" holds per main question.
	maxHoldPerQuestion = 3
	// VoiceHoldSeconds pauses the silence ladder after a hold request. Keep in
	// sync with frontend timing.ts EXTRA_THINK_TIME_MS.
	VoiceHoldSeconds = 30
)

// Applied actions reported on the answer receipt. The gateway does not copy a
// pure repeat/hold utterance into interview_qa; "*_after_answer" turns carry a
// partial answer and are kept verbatim.
const (
	appliedActionRepeat = "repeat"
	appliedActionHold   = "hold"
	afterAnswerSuffix   = "_after_answer"
)

func (s *WorkflowState) resetVoiceIntents() {
	s.RepeatCount = 0
	s.HoldCount = 0
	s.SilenceHoldUntil = time.Time{}
}

// handleVoiceIntent answers a spoken repeat/hold request or a silent turn that
// arrives while a hold is active. It reports whether the turn was handled.
func (r *interviewRun) handleVoiceIntent(signal SubmitAnswerSignal, async bool) bool {
	text := strings.TrimSpace(signal.AnswerText)
	fromContext := false
	if text == "" {
		// No spoken answer: the request may still sit in the gateway context.
		text = strings.TrimSpace(signal.ConversationalContext)
		if text == "" {
			return r.handleSilenceDuringHold(signal, async)
		}
		fromContext = true
	}
	// The context path falls back to the pre-existing silence handling
	// whenever the context is not a usable request.
	notHandled := func() bool {
		if fromContext {
			return r.handleSilenceDuringHold(signal, async)
		}
		return false
	}
	intent, residual := matchVoiceIntent(text)
	switch intent {
	case VoiceIntentRepeat:
		if r.state.RepeatCount > maxRepeatPerQuestion {
			return notHandled()
		}
	case VoiceIntentHold:
		if r.state.HoldCount >= maxHoldPerQuestion {
			return notHandled()
		}
	default:
		return notHandled()
	}
	// Versioned only once a request is recognised, so histories without one
	// carry no marker and replay unchanged.
	if fromContext &&
		workflow.GetVersion(r.ctx, voiceIntentContextChange, workflow.DefaultVersion, 1) < 1 {
		return notHandled()
	}
	if workflow.GetVersion(r.ctx, voiceIntentFastPathChange, workflow.DefaultVersion, 1) < 1 {
		return notHandled()
	}
	if fromContext {
		// The context is provenance for routing, never a scorable answer.
		residual = ""
	}

	resolvedIndex := r.resolveQuestionIndex(signal)
	questionText := r.questionTextFor(signal, resolvedIndex)
	applied := appliedActionRepeat
	if intent == VoiceIntentHold {
		applied = appliedActionHold
	}
	// Speech before the request ("Tôi nghĩ là REST, à bạn nhắc lại câu hỏi?")
	// is a real partial answer: keep it, exactly like any other answer text.
	if residual != "" {
		r.appendCandidateAnswer(residual)
		partial := signal
		partial.AnswerText = residual
		r.recordPendingAnswer(partial, questionText)
		applied += afterAnswerSuffix
	}
	if async {
		r.startAnswerProcessed(signal, "accepted", applied)
	} else {
		r.emitAnswerProcessed(signal, "accepted", applied)
	}

	// The candidate just spoke up: restart the silence ladder for this
	// question (the client resets its own count on the same turn).
	r.state.EncourageCount = 0
	baseQuestionID := stripSoftTurnSuffix(signal.QuestionID)
	lang := r.state.LanguagePreference
	seed := fmt.Sprintf("%s:%d:%s", r.state.SessionID, r.state.TurnSequence, intent)

	var spoken, questionID string
	if intent == VoiceIntentRepeat {
		r.state.RepeatCount++
		prompt := r.currentPromptText(questionText)
		if r.state.RepeatCount > maxRepeatPerQuestion {
			spoken = joinSpoken(repeatSummaryLead(lang), summarizeQuestion(prompt))
		} else {
			spoken = joinSpoken(pickSpoken(repeatLeadIns(lang), seed), prompt)
		}
		questionID = fmt.Sprintf("%s-repeat-%d", baseQuestionID, r.state.RepeatCount)
	} else {
		r.state.HoldCount++
		r.state.SilenceHoldUntil = workflow.Now(r.ctx).Add(VoiceHoldSeconds * time.Second)
		spoken = pickSpoken(holdReplies(lang), seed)
		questionID = fmt.Sprintf("%s-hold-%d", baseQuestionID, r.state.HoldCount)
	}
	r.logger.Info("[slo] voice_intent",
		"sessionId", r.state.SessionID,
		"questionId", signal.QuestionID,
		"intent", intent,
		"appliedAction", applied,
		"repeatCount", r.state.RepeatCount,
		"holdCount", r.state.HoldCount,
	)
	r.appendInterviewer(spoken)
	if err := r.emitGeneratedQuestion(questionID, spoken, "meta"); err != nil {
		r.failQuestionDelivery(err)
	}
	return true
}

// handleSilenceDuringHold keeps a silent report inside the hold window from
// advancing the ladder: it reassures once more without counting a nudge.
func (r *interviewRun) handleSilenceDuringHold(signal SubmitAnswerSignal, async bool) bool {
	if r.state.SilenceHoldUntil.IsZero() || strings.TrimSpace(signal.ConversationalContext) != "" {
		return false
	}
	if !workflow.Now(r.ctx).Before(r.state.SilenceHoldUntil) {
		return false
	}
	if async {
		r.startAnswerProcessed(signal, "accepted", appliedActionHold)
	} else {
		r.emitAnswerProcessed(signal, "accepted", appliedActionHold)
	}
	spoken := firstNudgeSpoken(r.state.LanguagePreference)
	r.appendInterviewer(spoken)
	questionID := fmt.Sprintf("%s-hold-%d", stripSoftTurnSuffix(signal.QuestionID), r.state.HoldCount)
	if err := r.emitGeneratedQuestion(questionID, spoken, "meta"); err != nil {
		r.failQuestionDelivery(err)
	}
	return true
}

// replayablePromptKinds are soft turns that are themselves a question the
// candidate may ask to hear again; nudges and redirects are not.
var replayablePromptKinds = map[string]bool{"follow_up": true, "clarify": true, "confirm": true}

// currentPromptText is what the candidate is answering right now: an active
// follow-up/clarify/confirm question, otherwise the main question.
func (r *interviewRun) currentPromptText(mainQuestionText string) string {
	soft := r.state.ActiveSoftPrompt
	if soft != nil && replayablePromptKinds[soft.Kind] && strings.TrimSpace(soft.Prompt) != "" {
		currentMain := ""
		if n := len(r.state.Questions); n > 0 {
			currentMain = stripSoftTurnSuffix(r.state.Questions[n-1].QuestionID)
		}
		if soft.QuestionID == currentMain {
			return strings.TrimSpace(soft.Prompt)
		}
	}
	if n := len(r.state.Questions); n > 0 {
		if plain := strings.TrimSpace(r.state.Questions[n-1].PlainText); plain != "" {
			return plain
		}
	}
	return strings.TrimSpace(mainQuestionText)
}

func joinSpoken(lead, body string) string {
	lead = strings.TrimSpace(lead)
	body = strings.TrimSpace(body)
	if body == "" {
		return lead
	}
	return lead + " " + body
}

// pickSpoken chooses deterministically (FNV of the seed) so replays match
// while the wording varies between turns.
func pickSpoken(pool []string, seed string) string {
	h := fnv.New32a()
	_, _ = h.Write([]byte(seed))
	return pool[int(h.Sum32()%uint32(len(pool)))]
}

// repeatLeadIns introduce a verbatim replay of the current question.
func repeatLeadIns(lang string) []string {
	if lang == "vi" {
		return []string{
			"Dạ, tôi nhắc lại nhé:",
			"Vâng, tôi nhắc lại câu hỏi nhé:",
			"Được chứ, câu hỏi là:",
		}
	}
	return []string{
		"Sure, here it is again:",
		"Of course, the question is:",
		"No problem, let me repeat it:",
	}
}

// repeatSummaryLead introduces the short version after the replay cap.
func repeatSummaryLead(lang string) string {
	if lang == "vi" {
		return "Tôi tóm tắt ngắn gọn câu hỏi nhé:"
	}
	return "In short, the question is:"
}

// holdReplies answer "give me a moment" warmly; nothing is asked or scored.
func holdReplies(lang string) []string {
	if lang == "vi" {
		return []string{
			"Dĩ nhiên, bạn cứ thong thả nhé.",
			"Được chứ, bạn cứ suy nghĩ thoải mái, khi nào sẵn sàng thì trả lời nhé.",
			"Không vội đâu, bạn cứ từ từ nhé.",
		}
	}
	return []string{
		"Of course, take your time.",
		"Sure, no rush. Answer whenever you're ready.",
		"Take all the time you need.",
	}
}

var sentenceRE = regexp.MustCompile(`[^.!?]+[.!?]*`)

// summarizeQuestion keeps the actual ask of a multi-sentence question: the
// last sentence ending in "?" (questions usually open with context), else the
// first sentence. A one-sentence question is returned as is.
func summarizeQuestion(question string) string {
	q := strings.TrimSpace(question)
	sentences := sentenceRE.FindAllString(q, -1)
	if len(sentences) <= 1 {
		return q
	}
	for i := len(sentences) - 1; i >= 0; i-- {
		s := strings.TrimSpace(sentences[i])
		if strings.HasSuffix(s, "?") {
			return s
		}
	}
	return strings.TrimSpace(sentences[0])
}
