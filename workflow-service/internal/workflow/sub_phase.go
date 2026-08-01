package workflow

// Interview sub-phase identifiers. These mirror the phases understood by the
// AI service (InterviewFlowManager) and are passed through as the
// x-interview-phase gRPC metadata header on GenerateQuestion.
const (
	SubPhaseCVDiscovery = "cv_discovery"
	SubPhaseWarmUp      = "warm_up"
	SubPhaseStructured  = "structured"
)

// minQuestionsForDiscovery is the shortest interview that can still afford to
// spend an opening turn on CV discovery / warm-up.
const minQuestionsForDiscovery = 3

// discoveryBudget returns how many opening questions are framed as CV
// discovery (or warm-up when there is no CV) before structured questioning.
//
// The budget only changes how a question is FRAMED — it never adds questions.
// HR-prescribed question banks therefore keep their exact count and ordering,
// and the AI service ignores the phase entirely on that path.
func discoveryBudget(maxQuestions int, hasCV bool) int {
	if maxQuestions < minQuestionsForDiscovery {
		return 0
	}
	budget := 1
	if hasCV {
		budget = 2
	}
	if half := maxQuestions / 2; budget > half {
		budget = half
	}
	return budget
}

// subPhaseForQuestionIndex derives the sub-phase for a 1-based main question
// index. Index 0 is the greeting turn, which bypasses phase-aware generation.
//
// Pure function: safe to call from workflow code under Temporal replay.
func subPhaseForQuestionIndex(questionIndex, maxQuestions int, hasCV bool) string {
	if questionIndex <= 0 {
		return SubPhaseStructured
	}
	if questionIndex > discoveryBudget(maxQuestions, hasCV) {
		return SubPhaseStructured
	}
	if hasCV {
		return SubPhaseCVDiscovery
	}
	return SubPhaseWarmUp
}

// openingSubPhase is the sub-phase the interview starts in, used to seed
// workflow state before the greeting turn.
func openingSubPhase(maxQuestions int, hasCV bool) string {
	return subPhaseForQuestionIndex(1, maxQuestions, hasCV)
}
