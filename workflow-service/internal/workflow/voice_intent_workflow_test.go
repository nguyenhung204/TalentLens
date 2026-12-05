package workflow

import (
	"context"
	"fmt"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/mock"
	"github.com/stretchr/testify/require"
	"go.temporal.io/sdk/testsuite"
	"go.temporal.io/sdk/workflow"
)

const voiceQuestionText = "Our API slows down at peak hours. How would you find the bottleneck?"

type voiceRecorder struct {
	mu          sync.Mutex
	questions   []EmitQuestionGeneratedInput
	receipts    []EmitAnswerProcessedInput
	routeInputs []RouteNextTurnInput
	evalAnswers []string
}

func (v *voiceRecorder) lastQuestion() EmitQuestionGeneratedInput {
	v.mu.Lock()
	defer v.mu.Unlock()
	return v.questions[len(v.questions)-1]
}

type voiceStep struct {
	at     time.Duration
	answer string
	// context is the gateway's conversational context (no_answer turns).
	context string
}

// runVoiceScenario drives greeting -> Q1, then one signal per step on the
// active turn (T2, T3, ...), then ends the session.
func runVoiceScenario(t *testing.T, lang string, legacy bool, routeAction string, steps []voiceStep) *voiceRecorder {
	t.Helper()
	return runVoiceScenarioVersions(t, lang, legacy, false, routeAction, steps)
}

// runVoiceScenarioVersions additionally lets a test replay a history recorded
// before voiceIntentContextChange existed (legacyContext).
func runVoiceScenarioVersions(t *testing.T, lang string, legacy, legacyContext bool, routeAction string, steps []voiceStep) *voiceRecorder {
	t.Helper()
	env := (&testsuite.WorkflowTestSuite{}).NewTestWorkflowEnvironment()
	registerTestActivities(env)
	rec := &voiceRecorder{}
	if legacy {
		env.OnGetVersion(voiceIntentFastPathChange, workflow.DefaultVersion, 1).Return(workflow.DefaultVersion)
	}
	if legacyContext {
		env.OnGetVersion(voiceIntentContextChange, workflow.DefaultVersion, 1).Return(workflow.DefaultVersion)
	}
	env.OnActivity(GenerateQuestionActivityName, mock.Anything, mock.Anything).Return(
		func(ctx context.Context, input GenerateQuestionInput) (*QuestionRecord, error) {
			if input.IsGreeting {
				return &QuestionRecord{QuestionID: "greeting", QuestionText: "Welcome!", Topic: "greeting"}, nil
			}
			return &QuestionRecord{
				QuestionID:   fmt.Sprintf("q-%d", input.QuestionIndex),
				QuestionText: voiceQuestionText,
				Topic:        "performance",
			}, nil
		})
	env.OnActivity(EmitQuestionGeneratedActivityName, mock.Anything, mock.Anything).Return(
		func(ctx context.Context, input EmitQuestionGeneratedInput) error {
			rec.mu.Lock()
			rec.questions = append(rec.questions, input)
			rec.mu.Unlock()
			return nil
		})
	env.OnActivity(EmitAnswerProcessedActivityName, mock.Anything, mock.Anything).Return(
		func(ctx context.Context, input EmitAnswerProcessedInput) error {
			rec.mu.Lock()
			rec.receipts = append(rec.receipts, input)
			rec.mu.Unlock()
			return nil
		})
	env.OnActivity(RouteNextTurnActivityName, mock.Anything, mock.Anything).Return(
		func(ctx context.Context, input RouteNextTurnInput) (*RouteNextTurnResult, error) {
			rec.mu.Lock()
			rec.routeInputs = append(rec.routeInputs, input)
			rec.mu.Unlock()
			return &RouteNextTurnResult{Action: routeAction, SpokenText: "Take your time."}, nil
		})
	env.OnActivity(EvaluateSessionActivityName, mock.Anything, mock.Anything).Return(
		func(ctx context.Context, input EvaluateSessionInput) (*SessionEvaluationResult, error) {
			rec.mu.Lock()
			for _, turn := range input.Turns {
				rec.evalAnswers = append(rec.evalAnswers, turn.AnswerText)
			}
			rec.mu.Unlock()
			return nil, assert.AnError
		})
	env.OnActivity(EvaluateAnswerActivityName, mock.Anything, mock.Anything).Return(&EvaluationRecord{Score: 7}, nil)

	env.RegisterDelayedCallback(func() {
		env.SignalWorkflow(CandidateEventSignalName, CandidateEventSignal{EventType: "joined"})
	}, 10*time.Millisecond)
	env.RegisterDelayedCallback(func() {
		env.SignalWorkflow(CandidateEventSignalName, CandidateEventSignal{EventType: "ready"})
	}, 50*time.Millisecond)
	var last time.Duration
	for i, step := range steps {
		i, step := i, step
		submission := fmt.Sprintf("sub-%d", i+1)
		if strings.TrimSpace(step.answer) == "" {
			submission = fmt.Sprintf("no-answer:%d", i+1)
		}
		env.RegisterDelayedCallback(func() {
			rec.mu.Lock()
			turn := rec.questions[len(rec.questions)-1].TurnID
			rec.mu.Unlock()
			env.SignalWorkflow(SubmitAnswerSignalName, SubmitAnswerSignal{
				SubmissionID:          submission,
				QuestionID:            "q-1",
				TurnID:                turn,
				AnswerText:            step.answer,
				ConversationalContext: step.context,
			})
		}, step.at)
		last = step.at
	}
	env.RegisterDelayedCallback(func() {
		env.SignalWorkflow(CommandSignalName, CommandSignal{Command: "end"})
	}, last+100*time.Millisecond)

	env.ExecuteWorkflow(InterviewWorkflow, WorkflowInput{
		SessionID: "session-voice", UserID: "user-voice", MaxQuestions: 3, LanguagePreference: lang,
	})
	require.True(t, env.IsWorkflowCompleted())
	require.NoError(t, env.GetWorkflowError())
	return rec
}

func ms(n int) time.Duration { return time.Duration(n) * time.Millisecond }

func TestVoiceRepeat_ReplaysCurrentQuestionWithoutRouterOrAnswer(t *testing.T) {
	rec := runVoiceScenario(t, "vi", false, "encourage", []voiceStep{
		{at: ms(100), answer: "Bạn nhắc lại câu hỏi được không?"},
	})
	q := rec.lastQuestion()
	assert.Equal(t, "q-1-repeat-1", q.QuestionID)
	assert.Equal(t, "meta", q.Topic)
	assert.True(t, strings.HasSuffix(q.QuestionText, voiceQuestionText), q.QuestionText)
	assert.True(t, containsString(repeatLeadIns("vi"), strings.TrimSpace(strings.TrimSuffix(q.QuestionText, voiceQuestionText))), q.QuestionText)
	assert.Empty(t, rec.routeInputs, "fast path must not call the LLM router")
	require.Len(t, rec.receipts, 1)
	assert.Equal(t, "accepted", rec.receipts[0].Status)
	assert.Equal(t, appliedActionRepeat, rec.receipts[0].AppliedAction)
	for _, answer := range rec.evalAnswers {
		assert.NotContains(t, answer, "nhắc lại", "a repeat request is never scored")
	}
}

func TestVoiceRepeat_CapThenSummaryThenRouter(t *testing.T) {
	ask := "Sorry, could you say that again?"
	rec := runVoiceScenario(t, "en", false, "encourage", []voiceStep{
		{at: ms(100), answer: ask}, {at: ms(200), answer: ask}, {at: ms(300), answer: ask},
		{at: ms(400), answer: ask}, {at: ms(500), answer: ask},
	})
	ids := []string{}
	for _, q := range rec.questions {
		ids = append(ids, q.QuestionID)
	}
	assert.Contains(t, ids, "q-1-repeat-3")
	summary := ""
	for _, q := range rec.questions {
		if q.QuestionID == "q-1-repeat-4" {
			summary = q.QuestionText
		}
	}
	assert.Equal(t, repeatSummaryLead("en")+" How would you find the bottleneck?", summary)
	require.Len(t, rec.routeInputs, 1, "the 5th request goes to the LLM router")
	assert.Equal(t, 0, rec.routeInputs[0].EncourageCount)
	assert.Equal(t, 0, rec.routeInputs[0].ClarifyCount, "repeats never touch clarify")
}

func TestVoiceRepeat_ResetsSilenceLadder(t *testing.T) {
	rec := runVoiceScenario(t, "vi", false, "encourage", []voiceStep{
		{at: ms(100), answer: ""}, // silence -> router -> encourage (count 1)
		{at: ms(200), answer: "Nhắc lại câu hỏi"},
		{at: ms(300), answer: ""}, // silence again: ladder restarted
	})
	require.Len(t, rec.routeInputs, 2)
	assert.Equal(t, 0, rec.routeInputs[0].EncourageCount)
	assert.Equal(t, 0, rec.routeInputs[1].EncourageCount, "repeat resets the silence ladder")
}

func TestVoiceRepeat_PartialAnswerIsKept(t *testing.T) {
	rec := runVoiceScenario(t, "vi", false, "encourage", []voiceStep{
		{at: ms(100), answer: "Tôi nghĩ là dùng REST, à mà bạn nhắc lại câu hỏi được không?"},
	})
	require.Len(t, rec.receipts, 1)
	assert.Equal(t, appliedActionRepeat+afterAnswerSuffix, rec.receipts[0].AppliedAction)
	assert.Equal(t, "q-1-repeat-1", rec.lastQuestion().QuestionID)
	joined := strings.Join(rec.evalAnswers, "|")
	assert.Contains(t, joined, "Tôi nghĩ là dùng REST")
	assert.NotContains(t, joined, "nhắc lại câu hỏi")
}

func TestVoiceHold_WarmReplyAndPausesLadder(t *testing.T) {
	rec := runVoiceScenario(t, "vi", false, "encourage", []voiceStep{
		{at: ms(100), answer: "Để tôi suy nghĩ chút"},
		{at: ms(200), answer: ""},                  // inside the 30 s hold
		{at: ms(200) + 31*time.Second, answer: ""}, // hold expired
	})
	require.GreaterOrEqual(t, len(rec.questions), 4)
	hold := rec.questions[len(rec.questions)-3]
	assert.Equal(t, "q-1-hold-1", hold.QuestionID)
	assert.True(t, containsString(holdReplies("vi"), hold.QuestionText), hold.QuestionText)
	during := rec.questions[len(rec.questions)-2]
	assert.Equal(t, firstNudgeSpoken("vi"), during.QuestionText)
	require.Len(t, rec.routeInputs, 1, "silence inside the hold never reaches the ladder")
	assert.Equal(t, 0, rec.routeInputs[0].EncourageCount)
	assert.Equal(t, appliedActionHold, rec.receipts[0].AppliedAction)
	assert.Equal(t, appliedActionHold, rec.receipts[1].AppliedAction)
}

// Executions recorded before the fast path keep routing these utterances
// through RouteNextTurn (replay safety for in-flight interviews).
func TestVoiceIntent_LegacyVersionUsesRouter(t *testing.T) {
	rec := runVoiceScenario(t, "vi", true, "meta", []voiceStep{
		{at: ms(100), answer: "Bạn nhắc lại câu hỏi được không?"},
	})
	require.Len(t, rec.routeInputs, 1)
	assert.Equal(t, "q-1-meta-1", rec.lastQuestion().QuestionID)
}

func TestSummarizeQuestion(t *testing.T) {
	t.Parallel()
	assert.Equal(t, "How would you find the bottleneck?", summarizeQuestion(voiceQuestionText))
	assert.Equal(t, "Tell me about Go.", summarizeQuestion("Tell me about Go."))
}

func TestVoiceIntentTexts_NoCrossLanguageLeak(t *testing.T) {
	t.Parallel()
	vi := append(append([]string{repeatSummaryLead("vi")}, repeatLeadIns("vi")...), holdReplies("vi")...)
	en := append(append([]string{repeatSummaryLead("en")}, repeatLeadIns("en")...), holdReplies("en")...)
	for _, text := range en {
		assert.False(t, viDiacritics.MatchString(strings.ToLower(text)), "EN text has Vietnamese: %q", text)
	}
	for _, text := range vi {
		low := strings.ToLower(text)
		assert.False(t, enFunctionWord.MatchString(low), "VI text has English: %q", text)
		assert.False(t, viAnhEm.MatchString(low), "VI text must use tôi/bạn: %q", text)
	}
}
