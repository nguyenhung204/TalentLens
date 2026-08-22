package workflow

import "strings"

const (
	previousTopicsCap  = 4
	answerSoFarCharCap = 280
)

// PreviousTopic is a compact prior-question map for RouteNextTurn.
type PreviousTopic struct {
	QuestionIndex    int      `json:"questionIndex"`
	QuestionText     string   `json:"questionText"`
	ExpectedConcepts []string `json:"expectedConcepts,omitempty"`
	AnswerSoFar      string   `json:"answerSoFar,omitempty"`
}

// OverlapHit credits a prior bank index while the FSM stays on the current question.
type OverlapHit struct {
	QuestionIndex int     `json:"questionIndex"`
	Excerpt       string  `json:"excerpt"`
	Confidence    float32 `json:"confidence,omitempty"`
	Evidence      string  `json:"evidence,omitempty"`
	IsExplicit    bool    `json:"isExplicit,omitempty"`
}

func truncateAnswerSoFar(text string) string {
	trimmed := strings.TrimSpace(text)
	if len(trimmed) <= answerSoFarCharCap {
		return trimmed
	}
	runes := []rune(trimmed)
	if len(runes) <= answerSoFarCharCap {
		return trimmed
	}
	return strings.TrimSpace(string(runes[len(runes)-answerSoFarCharCap:])) + "…"
}

func questionIDForIndex(state *WorkflowState, index int) string {
	if state == nil || index <= 0 {
		return ""
	}
	for _, q := range state.Questions {
		if q.QuestionIndex == index && q.QuestionID != "" {
			return q.QuestionID
		}
	}
	return ""
}

func questionTextForIndex(state *WorkflowState, index int) string {
	if state == nil || index <= 0 {
		return ""
	}
	for _, q := range state.Questions {
		if q.QuestionIndex == index {
			if q.QuestionText != "" {
				return q.QuestionText
			}
			return q.Text
		}
	}
	return ""
}

func answerSoFarForIndex(state *WorkflowState, index int) string {
	if state == nil || index <= 0 {
		return ""
	}
	for _, p := range state.PendingAnswers {
		if p.QuestionIndex == index {
			return truncateAnswerSoFar(p.AnswerText)
		}
	}
	return ""
}

// buildPreviousTopics returns up to 4 earlier bank questions (not the current index).
func buildPreviousTopics(state *WorkflowState, currentIndex int) []PreviousTopic {
	if state == nil {
		return nil
	}
	out := make([]PreviousTopic, 0, previousTopicsCap)
	for _, q := range state.Questions {
		idx := q.QuestionIndex
		if idx <= 0 || idx >= currentIndex {
			continue
		}
		topic := q.Topic
		if topic == "greeting" || topic == "encourage" || topic == "clarify" ||
			topic == "redirect" || topic == "acknowledge" || topic == "closing" ||
			topic == "follow_up" || topic == "confirm" {
			continue
		}
		out = append(out, PreviousTopic{
			QuestionIndex:    idx,
			QuestionText:     strings.TrimSpace(firstNonEmpty(q.QuestionText, q.Text)),
			ExpectedConcepts: append([]string(nil), q.ExpectedConcepts...),
			AnswerSoFar:      answerSoFarForIndex(state, idx),
		})
	}
	if len(out) > previousTopicsCap {
		out = out[len(out)-previousTopicsCap:]
	}
	return out
}

func firstNonEmpty(values ...string) string {
	for _, v := range values {
		if strings.TrimSpace(v) != "" {
			return v
		}
	}
	return ""
}
