package workflow

import (
	"hash/fnv"
	"strings"
)

const (
	meatyWordThresholdEN     = 30
	meatyWordThresholdVI     = 45
	meatyDurationThreshold   = int64(10_000) // 10s
	minimumSoftTurnRelevance = float32(0.60)
)

// applyRouteRelevanceGuard is a fail-closed ownership boundary: a fluent LLM
// cannot spend a clarify/follow-up/confirm turn on a rubric topic unless it
// explicitly judged that turn relevant. The workflow, not the prompt, applies
// this rule. A topic without a rubric remains conversationally flexible.
func applyRouteRelevanceGuard(action string, relevance float32, expected []string) string {
	if len(expected) == 0 {
		return action
	}
	switch strings.ToLower(strings.TrimSpace(action)) {
	case "clarify", "follow_up", "confirm":
		if relevance < minimumSoftTurnRelevance {
			return "next"
		}
	}
	return action
}

// wordThresholdForLanguage returns the Dynamic Clarify word floor.
// language must come from WorkflowState (deterministic) — never guessed.
func wordThresholdForLanguage(language string) int {
	if strings.EqualFold(strings.TrimSpace(language), "vi") {
		return meatyWordThresholdVI
	}
	return meatyWordThresholdEN
}

// answerIsMeaty reports whether a candidate turn warrants a second clarify.
func answerIsMeaty(answerWordCount int, answerDurationMs int64, language string) bool {
	if answerWordCount >= wordThresholdForLanguage(language) {
		return true
	}
	return answerDurationMs > 0 && answerDurationMs >= meatyDurationThreshold
}

// maxMetaPerQuestion caps interaction (meta) turns on a single main question so
// a candidate cannot stall or fish for hints indefinitely. After the cap the
// workflow advances to the next question.
const maxMetaPerQuestion = 3

// Silence ladder (no speech at all on a main question). The client reports a
// silent window every SilenceNudgeIntervalSeconds (frontend timing.ts
// NO_SPEECH_SILENCE_MS); keep the two in sync — TestSilenceLadderMatchesClientTiming
// checks it. Tier 1 (~15 s): gentle "take your time"; tier 2 (~30 s): hint that
// the candidate can just say "repeat the question"; tier 3 (>= SilenceAdvanceAfterSeconds total): move on
// kindly. Nudges are reassurance, never counted as a fault.
const (
	SilenceNudgeIntervalSeconds = 15
	SilenceNudgesBeforeAdvance  = 2
	SilenceAdvanceAfterSeconds  = SilenceNudgeIntervalSeconds * (SilenceNudgesBeforeAdvance + 1)
)

// resolveSilenceEscalation decides the deterministic reply to a SILENT turn
// (empty answer), given how many encourage nudges already fired on this main
// question. Every tier is deterministic (no LLM call) so the wording is always
// the calm, pressure-free script.
func resolveSilenceEscalation(encourageCount int, language string) (action, spoken string) {
	switch {
	case encourageCount >= SilenceNudgesBeforeAdvance:
		return "next", silenceAdvanceSpoken(language)
	case encourageCount == 1:
		return "encourage", secondNudgeSpoken(language)
	default:
		return "encourage", firstNudgeSpoken(language)
	}
}

// firstNudgeSpoken is the first, gentlest silence prompt (~15 s of silence).
func firstNudgeSpoken(lang string) string {
	if lang == "vi" {
		return "Bạn cứ thoải mái suy nghĩ nhé, khi nào sẵn sàng thì bạn trả lời."
	}
	return "Take all the time you need to think — answer whenever you're ready."
}

// secondNudgeSpoken (~30 s of silence) points the candidate to the spoken
// "repeat the question" request the workflow answers on the voice-intent fast
// path, without revealing anything about the answer.
func secondNudgeSpoken(lang string) string {
	if lang == "vi" {
		return "Nếu cần, bạn cứ nói \"nhắc lại câu hỏi\" nhé."
	}
	return "If it helps, just say \"repeat the question\"."
}

// silenceAdvanceSpoken gracefully moves on after repeated silence so the
// interview never gets stuck waiting on a candidate who is not responding.
// Later answers are evaluated across the whole session, so the candidate can
// genuinely add to this topic afterwards.
func silenceAdvanceSpoken(lang string) string {
	if lang == "vi" {
		return "Không sao, chúng ta sang câu tiếp theo nhé — nếu nhớ ra điều gì, bạn có thể bổ sung trong các câu trả lời sau."
	}
	return "No problem, let's move on to the next question — if anything comes to mind later, feel free to add it in a later answer."
}

// applyRouteCaps enforces the per-question soft-turn budgets: up to 2 encourage
// nudges (tiered silence), up to 2 clarify when meaty, 1 consecutive redirect,
// and passes meta through (capped in routeLiveTurn). Caps are owned by the workflow.
func applyRouteCaps(
	action string,
	encourageCount, clarifyCount, consecutiveRedirects int,
	answerWordCount int,
	answerDurationMs int64,
	language string,
	followUpDepth int,
) string {
	normalized := strings.ToLower(strings.TrimSpace(action))
	switch normalized {
	case "follow_up", "confirm":
		return normalized
	case "encourage":
		// Tiered silence: allow up to TWO gentle nudges (encourage #1 then a
		// softer "want me to repeat?" #2), then advance so a silent candidate
		// never deadlocks the interview. The escalation text is chosen by
		// resolveSilenceEscalation / the silent guard, not here.
		if encourageCount >= 2 {
			return "next"
		}
		return "encourage"
	case "meta":
		// Interaction turn — stays on the CURRENT question. The per-question cap
		// (maxMetaPerQuestion) is enforced in routeLiveTurn where MetaCount is
		// available; here it simply passes through.
		return "meta"
	case "clarify":
		if followUpDepth >= 1 {
			return "next"
		}
		if clarifyCount >= 2 {
			return "next"
		}
		if clarifyCount >= 1 {
			if answerIsMeaty(answerWordCount, answerDurationMs, language) {
				return "clarify"
			}
			return "next"
		}
		return "clarify"
	case "redirect":
		if consecutiveRedirects >= 1 {
			return "next"
		}
		return "redirect"
	case "wait":
		// Second silence after encourage: keep the mic open, emit nothing.
		return "wait"
	default:
		return "next"
	}
}

// prependAcknowledge merges a short spoken bridge into the next main question
// so the gateway emits a single TTS turn (no intermediate acknowledge action).
func prependAcknowledge(spoken, questionText string) string {
	ack := strings.TrimSpace(spoken)
	q := strings.TrimSpace(questionText)
	if ack == "" {
		return q
	}
	if q == "" {
		return ack
	}
	// Avoid duplicating if the model already included the question.
	if strings.Contains(strings.ToLower(ack), strings.ToLower(q)) {
		return ack
	}
	// Separate ack and bank question into two sentences so VieNeu pauses
	// (em-dash preprocess) and the 3-beat bridge stays audible.
	if !strings.HasSuffix(ack, ".") && !strings.HasSuffix(ack, "?") && !strings.HasSuffix(ack, "!") {
		ack += "."
	}
	return ack + " " + q
}

// Prefer the LLM spoken bridge when the applied action matches the model
// route. When caps remapped the action, speak action-appropriate fallback
// text so encourage wording is not TTS'd while advancing to next.
func resolveSpokenAfterCaps(routeAction, appliedAction, llmSpoken, language, confirmTopic string) string {
	routeAct := strings.ToLower(strings.TrimSpace(routeAction))
	action := strings.ToLower(strings.TrimSpace(appliedAction))
	spoken := strings.TrimSpace(llmSpoken)

	if action == "next" && routeAct == "redirect" {
		return redirectBarrierSpoken(language)
	}
	// Caps remapped the route — don't keep soft-turn wording for a different action.
	if routeAct != "" && action != "" && routeAct != action {
		if action == "clarify" {
			return clarifyFallbackSpoken(language)
		}
		if action == "confirm" {
			return confirmFallbackSpoken(language, confirmTopic)
		}
		if action == "follow_up" {
			return followUpFallbackSpoken(language, confirmTopic)
		}
		if action == "next" {
			return routeBridgeSpoken(language, routeAct+"|"+spoken)
		}
	}
	if spoken != "" {
		return spoken
	}
	if action == "clarify" {
		return clarifyFallbackSpoken(language)
	}
	if action == "confirm" {
		return confirmFallbackSpoken(language, confirmTopic)
	}
	if action == "follow_up" {
		return followUpFallbackSpoken(language, confirmTopic)
	}
	return routeBridgeSpoken(language, routeAct)
}

func routeFallbackSpoken(lang string) string {
	return bridgePoolNext(lang)[0]
}

// bridgePoolNext is the named pool of neutral bridges before the next main
// question (mirrors ai-service ROUTE_BRIDGE_POOL_NEXT). First entry is the
// legacy default.
func bridgePoolNext(lang string) []string {
	if lang == "vi" {
		return []string{
			"Cảm ơn bạn. Chúng ta sẽ chuyển sang câu hỏi tiếp theo.",
			"Cảm ơn bạn đã chia sẻ. Chúng ta cùng sang câu tiếp theo nhé.",
			"Tôi đã ghi nhận ý của bạn. Chúng ta tiếp tục nhé.",
			"Cảm ơn bạn. Giờ tôi xin hỏi câu tiếp theo.",
			"Rất cảm ơn phần chia sẻ của bạn. Chúng ta sang câu kế tiếp nhé.",
		}
	}
	return []string{
		"Thank you. Let's move on to the next question.",
		"Thanks for sharing that. Let's go to the next question.",
		"Got it, thank you. Here's the next one.",
		"Thanks, I've noted that. Let's continue.",
		"Alright, thank you. On to the next question.",
	}
}

// routeBridgeSpoken picks a bridge deterministically from the pool (FNV of the
// seed) so workflow replays stay identical while wording varies between turns.
func routeBridgeSpoken(lang, seed string) string {
	pool := bridgePoolNext(lang)
	h := fnv.New32a()
	_, _ = h.Write([]byte(seed))
	return pool[int(h.Sum32()%uint32(len(pool)))]
}

func openingBridge(lang string) string {
	if lang == "vi" {
		return "Cảm ơn bạn. Bây giờ chúng ta bắt đầu nhé"
	}
	return "Great. Let's begin"
}

func clarifyFallbackSpoken(lang string) string {
	if lang == "vi" {
		return "Bạn có thể chia sẻ thêm một ví dụ cụ thể được không?"
	}
	return "Could you share a bit more detail or a concrete example?"
}

func redirectBarrierSpoken(lang string) string {
	if lang == "vi" {
		return "Những nội dung đó chúng ta có thể trao đổi sau với HR. Bây giờ hãy chuyển sang câu hỏi tiếp theo."
	}
	return "We can discuss those details later with HR. Let's move on to the next question."
}

// closingSpoken ends every interview type (no "technical round" assumption) and
// states the next step without promising a timeline we cannot guarantee.
func closingSpoken(lang string) string {
	if lang == "vi" {
		return "Buổi phỏng vấn của chúng ta đến đây là kết thúc. Cảm ơn bạn rất nhiều vì đã dành thời gian và chia sẻ cởi mở hôm nay. Đội ngũ tuyển dụng sẽ xem xét các câu trả lời của bạn và liên hệ với bạn về bước tiếp theo. Chúc bạn một ngày tốt lành!"
	}
	return "That brings our interview to a close. Thank you sincerely for your time and for sharing so openly today. The hiring team will review your answers and contact you about the next step. Have a great day!"
}

func countWords(text string) int {
	fields := strings.Fields(strings.TrimSpace(text))
	return len(fields)
}
