package workflow

import (
	"strings"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

// R-19: the gateway holds a short "nhắc là câu hỏi" back as a weak final, so
// the candidate's request reaches the workflow only as the conversational
// context of a no_answer turn (AnswerText is empty). It must be answered like
// a spoken repeat, not encouraged, and the context is never scored.
func TestVoiceIntentFromConversationalContext(t *testing.T) {
	rec := runVoiceScenario(t, "vi", false, "encourage", []voiceStep{
		{at: ms(100), answer: "", context: "nhắc là câu hỏi"},
	})
	q := rec.lastQuestion()
	assert.Equal(t, "q-1-repeat-1", q.QuestionID)
	assert.Equal(t, "meta", q.Topic)
	assert.True(t, strings.HasSuffix(q.QuestionText, voiceQuestionText), q.QuestionText)
	assert.Empty(t, rec.routeInputs, "context intent must not call the LLM router")
	require.Len(t, rec.receipts, 1)
	assert.Equal(t, "accepted", rec.receipts[0].Status)
	assert.Equal(t, appliedActionRepeat, rec.receipts[0].AppliedAction)
	for _, answer := range rec.evalAnswers {
		assert.NotContains(t, answer, "nhắc là câu hỏi", "context is never a scored answer")
	}
}

// R-19: a hold request found only in the context behaves like a spoken hold.
func TestVoiceIntentFromConversationalContext_Hold(t *testing.T) {
	rec := runVoiceScenario(t, "vi", false, "encourage", []voiceStep{
		{at: ms(100), answer: "", context: "Để tôi suy nghĩ chút"},
	})
	assert.Equal(t, "q-1-hold-1", rec.lastQuestion().QuestionID)
	assert.Empty(t, rec.routeInputs)
	require.Len(t, rec.receipts, 1)
	assert.Equal(t, appliedActionHold, rec.receipts[0].AppliedAction)
}

// A context that is not an intent keeps the old behaviour: straight to the router.
func TestVoiceIntentFromConversationalContext_NoIntentGoesToRouter(t *testing.T) {
	rec := runVoiceScenario(t, "vi", false, "encourage", []voiceStep{
		{at: ms(100), answer: "", context: "ừm tôi nghĩ là"},
	})
	require.Len(t, rec.routeInputs, 1)
}

// Replay safety: a history recorded before voiceIntentContextChange has no
// marker, so a context-only request keeps going through the router.
func TestVoiceIntentFromConversationalContext_LegacyVersionUsesRouter(t *testing.T) {
	rec := runVoiceScenarioVersions(t, "vi", false, true, "encourage", []voiceStep{
		{at: ms(100), answer: "", context: "nhắc là câu hỏi"},
	})
	require.Len(t, rec.routeInputs, 1)
	assert.Equal(t, "q-1-encourage-1", rec.lastQuestion().QuestionID)
}

// R-29: a "wait" route emits an accepted receipt that says so, which is what
// lets the client reopen the turn instead of staying on "thinking".
func TestRouteWaitEmitsReceiptWithAppliedAction(t *testing.T) {
	rec := runVoiceScenario(t, "vi", false, "wait", []voiceStep{
		{at: ms(100), answer: "Tôi sẽ đo p95 rồi dùng profiler để tìm điểm nghẽn trước tiên"},
	})
	require.Len(t, rec.receipts, 1)
	assert.Equal(t, "accepted", rec.receipts[0].Status)
	assert.Equal(t, "wait", rec.receipts[0].AppliedAction)
	require.Len(t, rec.questions, 2, "wait emits no new question (greeting + Q1 only)")
}
