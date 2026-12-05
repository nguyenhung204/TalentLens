package workflow

import (
	"strings"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

// R-19 (tester, job 007): a context that carries an answer fragment plus a
// repeat request is still only provenance. The request is honoured, and the
// fragment is never recorded or scored as the candidate's answer.
func TestVoiceIntentFromConversationalContext_ResidualIsNeverScored(t *testing.T) {
	rec := runVoiceScenario(t, "vi", false, "encourage", []voiceStep{
		{at: ms(100), answer: "", context: "Tôi dùng Redis để cache dữ liệu phiên, bạn nhắc lại câu hỏi được không"},
	})
	assert.Equal(t, "q-1-repeat-1", rec.lastQuestion().QuestionID)
	assert.Empty(t, rec.routeInputs, "context intent must not call the LLM router")
	require.Len(t, rec.receipts, 1)
	assert.Equal(t, appliedActionRepeat, rec.receipts[0].AppliedAction)
	for _, answer := range rec.evalAnswers {
		assert.False(t, strings.Contains(answer, "Redis"), "context fragment was scored: %q", answer)
	}
}
