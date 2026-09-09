package workflow

import "strings"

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

// resolveSilenceEscalation decides the deterministic reply to a SILENT turn
// (empty answer), given how many encourage nudges already fired on this main
// question. It returns ("", "") for the first silence so the caller defers to
// the LLM for a natural first nudge; tier 2 emits a softer nudge; tier 3+ auto
// advances. This keeps the tiered-silence policy in one testable place.
func resolveSilenceEscalation(encourageCount int, language string) (action, spoken string) {
	switch {
	case encourageCount >= 2:
		return "next", silenceAdvanceSpoken(language)
	case encourageCount == 1:
		return "encourage", secondNudgeSpoken(language)
	default:
		return "", "" // first silence → let the LLM produce a natural nudge
	}
}

// secondNudgeSpoken is the softer second silence prompt — it offers to repeat
// the question and reassures the candidate, without revealing anything.
func secondNudgeSpoken(lang string) string {
	if lang == "vi" {
		return "Nếu cần, tôi có thể nhắc lại câu hỏi. Bạn cứ từ từ trả lời theo ý mình nhé."
	}
	return "If it helps, I can repeat the question. Take your time and answer in your own words."
}

// silenceAdvanceSpoken gracefully moves on after repeated silence so the
// interview never gets stuck waiting on a candidate who is not responding.
func silenceAdvanceSpoken(lang string) string {
	if lang == "vi" {
		return "Không sao, chúng ta sẽ chuyển sang câu hỏi tiếp theo nhé."
	}
	return "No problem, let's move on to the next question."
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
			return routeFallbackSpoken(language)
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
	return routeFallbackSpoken(language)
}

func routeFallbackSpoken(lang string) string {
	if lang == "vi" {
		return "Cảm ơn bạn. Chúng ta sẽ chuyển sang câu hỏi tiếp theo."
	}
	return "Thank you. Let's move on to the next question."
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

func closingSpoken(lang string) string {
	if lang == "vi" {
		return "Cảm ơn bạn đã tham gia buổi phỏng vấn hôm nay. Chúng tôi đã thu thập đủ thông tin cần thiết. Đội ngũ HR sẽ xem xét kết quả và liên hệ sớm. Chúc bạn một ngày tốt lành!"
	}
	return "Thank you for your detailed answers today. We have gathered all the information needed for this technical round. Our HR team will review your results and contact you soon. Have a great day!"
}

func countWords(text string) int {
	fields := strings.Fields(strings.TrimSpace(text))
	return len(fields)
}
