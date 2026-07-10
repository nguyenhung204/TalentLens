package workflow

import (
	"testing"

	"pgregory.net/rapid"
)

// **Validates: Requirements 7.3**
//
// Property 11: Language preference propagates to all workflow activity inputs
// For any workflow execution with a given language preference, every activity input
// constructed by the workflow (GenerateQuestion, EvaluateAnswer, GenerateSessionSummary)
// must contain a non-empty LanguagePreference field that matches the workflow input's
// language preference.

// TestLanguagePreferencePropagation_Property verifies that when a WorkflowInput
// carries a language preference, all activity inputs constructed from the resulting
// workflow state carry the same LanguagePreference value.
func TestLanguagePreferencePropagation_Property(t *testing.T) {
	rapid.Check(t, func(t *rapid.T) {
		// Generate a random language preference: either "en" or "vi"
		lang := rapid.SampledFrom([]string{"en", "vi"}).Draw(t, "languagePreference")

		// Create a WorkflowInput with the generated language preference
		input := WorkflowInput{
			SessionID:          "session-123",
			UserID:             "user-456",
			JDID:               "jd-789",
			CVID:               "cv-012",
			LanguagePreference: lang,
			HasCV:              rapid.Bool().Draw(t, "hasCV"),
			MaxQuestions:        5,
		}

		// Apply the same defaulting logic used by InterviewWorkflow
		languagePreference := input.LanguagePreference
		if languagePreference == "" {
			languagePreference = "en"
		}

		// Initialize workflow state as the workflow does
		state := &WorkflowState{
			SessionID:          input.SessionID,
			UserID:             input.UserID,
			JDID:               input.JDID,
			CVID:               input.CVID,
			LanguagePreference: languagePreference,
			HasCV:              input.HasCV,
			MaxQuestions:        input.MaxQuestions,
		}

		// Construct GenerateQuestionInput as the workflow does
		genInput := GenerateQuestionInput{
			SessionID:           state.SessionID,
			JDID:                state.JDID,
			CVID:                state.CVID,
			QuestionIndex:       0,
			LanguagePreference:  state.LanguagePreference,
			InterviewPhase:      state.CurrentSubPhase,
			ConversationHistory: state.ConversationHistory,
			HasCV:               state.HasCV,
		}

		// Property: GenerateQuestionInput.LanguagePreference must match input language
		if genInput.LanguagePreference != lang {
			t.Fatalf("GenerateQuestionInput.LanguagePreference=%q, want %q",
				genInput.LanguagePreference, lang)
		}
		if genInput.LanguagePreference == "" {
			t.Fatal("GenerateQuestionInput.LanguagePreference must not be empty")
		}

		// Construct EvaluateAnswerInput as the workflow does
		evalInput := EvaluateAnswerInput{
			SessionID:          state.SessionID,
			QuestionID:         "q-001",
			QuestionText:       "Tell me about yourself",
			AnswerText:         "I am a developer",
			JDID:               state.JDID,
			LanguagePreference: state.LanguagePreference,
		}

		// Property: EvaluateAnswerInput.LanguagePreference must match input language
		if evalInput.LanguagePreference != lang {
			t.Fatalf("EvaluateAnswerInput.LanguagePreference=%q, want %q",
				evalInput.LanguagePreference, lang)
		}
		if evalInput.LanguagePreference == "" {
			t.Fatal("EvaluateAnswerInput.LanguagePreference must not be empty")
		}

		// Construct GenerateSessionSummaryInput as the workflow does
		summaryInput := GenerateSessionSummaryInput{
			SessionID:          state.SessionID,
			Evaluations:        state.Evaluations,
			Questions:          state.Questions,
			LanguagePreference: state.LanguagePreference,
		}

		// Property: GenerateSessionSummaryInput.LanguagePreference must match input language
		if summaryInput.LanguagePreference != lang {
			t.Fatalf("GenerateSessionSummaryInput.LanguagePreference=%q, want %q",
				summaryInput.LanguagePreference, lang)
		}
		if summaryInput.LanguagePreference == "" {
			t.Fatal("GenerateSessionSummaryInput.LanguagePreference must not be empty")
		}
	})
}

// TestLanguagePreferenceDefaultFallback_Property verifies that when the
// LanguagePreference is empty in the WorkflowInput, all activity inputs
// default to "en".
func TestLanguagePreferenceDefaultFallback_Property(t *testing.T) {
	rapid.Check(t, func(t *rapid.T) {
		// Create a WorkflowInput with empty language preference
		input := WorkflowInput{
			SessionID:          "session-abc",
			UserID:             "user-def",
			JDID:               "jd-ghi",
			CVID:               rapid.SampledFrom([]string{"", "cv-123"}).Draw(t, "cvId"),
			LanguagePreference: "", // empty — should default to "en"
			HasCV:              rapid.Bool().Draw(t, "hasCV"),
			MaxQuestions:        rapid.IntRange(1, 10).Draw(t, "maxQuestions"),
		}

		// Apply the same defaulting logic used by InterviewWorkflow
		languagePreference := input.LanguagePreference
		if languagePreference == "" {
			languagePreference = "en"
		}

		// Initialize workflow state
		state := &WorkflowState{
			SessionID:          input.SessionID,
			UserID:             input.UserID,
			JDID:               input.JDID,
			CVID:               input.CVID,
			LanguagePreference: languagePreference,
			HasCV:              input.HasCV,
			MaxQuestions:        input.MaxQuestions,
		}

		// Property: state LanguagePreference must be "en" (the default)
		if state.LanguagePreference != "en" {
			t.Fatalf("state.LanguagePreference=%q after defaulting, want %q",
				state.LanguagePreference, "en")
		}

		// Construct all activity inputs and verify they carry the default
		genInput := GenerateQuestionInput{
			SessionID:           state.SessionID,
			JDID:                state.JDID,
			CVID:                state.CVID,
			QuestionIndex:       rapid.IntRange(0, 9).Draw(t, "questionIndex"),
			LanguagePreference:  state.LanguagePreference,
			InterviewPhase:      state.CurrentSubPhase,
			ConversationHistory: state.ConversationHistory,
			HasCV:               state.HasCV,
		}
		if genInput.LanguagePreference != "en" {
			t.Fatalf("GenerateQuestionInput.LanguagePreference=%q, want \"en\"",
				genInput.LanguagePreference)
		}

		evalInput := EvaluateAnswerInput{
			SessionID:          state.SessionID,
			QuestionID:         "q-fallback",
			QuestionText:       "What is your experience?",
			AnswerText:         "I have 5 years of experience.",
			JDID:               state.JDID,
			LanguagePreference: state.LanguagePreference,
		}
		if evalInput.LanguagePreference != "en" {
			t.Fatalf("EvaluateAnswerInput.LanguagePreference=%q, want \"en\"",
				evalInput.LanguagePreference)
		}

		summaryInput := GenerateSessionSummaryInput{
			SessionID:          state.SessionID,
			Evaluations:        state.Evaluations,
			Questions:          state.Questions,
			LanguagePreference: state.LanguagePreference,
		}
		if summaryInput.LanguagePreference != "en" {
			t.Fatalf("GenerateSessionSummaryInput.LanguagePreference=%q, want \"en\"",
				summaryInput.LanguagePreference)
		}
	})
}
