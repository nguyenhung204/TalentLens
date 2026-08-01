package workflow

import "strings"

// applyRouteCaps enforces max 1 encourage, 1 clarify, and 1 consecutive redirect
// per main question. Caps are owned by the workflow (not the activity).
// When encourage is exhausted, prefer clarify (if unused) before forcing next.
// A second consecutive redirect is forced to next (HR boundary).
func applyRouteCaps(action string, encourageCount, clarifyCount, consecutiveRedirects int) string {
	normalized := strings.ToLower(strings.TrimSpace(action))
	switch normalized {
	case "encourage":
		if encourageCount >= 1 {
			if clarifyCount == 0 {
				return "clarify"
			}
			return "next"
		}
		return "encourage"
	case "clarify":
		if clarifyCount >= 1 {
			return "next"
		}
		return "clarify"
	case "redirect":
		if consecutiveRedirects >= 1 {
			return "next"
		}
		return "redirect"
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
	return ack + " " + q
}

func routeFallbackSpoken(lang string) string {
	if lang == "vi" {
		return "Cảm ơn bạn. Chúng ta sẽ chuyển sang câu hỏi tiếp theo."
	}
	return "Thank you. Let's move on to the next question."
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
