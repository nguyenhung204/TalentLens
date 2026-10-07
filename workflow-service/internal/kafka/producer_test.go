package kafka

import (
	"testing"

	"github.com/google/uuid"
	"github.com/stretchr/testify/assert"
)

func TestDeterministicEventID_StablePerLogicalEvent(t *testing.T) {
	a := deterministicEventID(TopicQuestionGenerated, "s-1", "s-1:T3", "q-2")
	b := deterministicEventID(TopicQuestionGenerated, "s-1", "s-1:T3", "q-2")
	assert.Equal(t, a, b, "a retried emit must reuse the same event_id")
	_, err := uuid.Parse(a)
	assert.NoError(t, err)

	assert.NotEqual(t, a, deterministicEventID(TopicQuestionGenerated, "s-1", "s-1:T4", "q-2"))
	assert.NotEqual(t, a, deterministicEventID(TopicAnswerProcessed, "s-1", "s-1:T3", "q-2"))
	// Length-prefixing keeps shifted separators from colliding.
	assert.NotEqual(t,
		deterministicEventID(TopicAnswerProcessed, "a|b", "c"),
		deterministicEventID(TopicAnswerProcessed, "a", "b|c"))
}
