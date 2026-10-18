package workflow

import (
	"context"
	"database/sql"
	"encoding/json"
	"fmt"
	"log"
	"sort"
	"strings"

	pb "github.com/ai-interview/generated"
	"github.com/ai-interview/workflow-service/internal/tracing"
	"go.opentelemetry.io/otel/codes"
	"google.golang.org/grpc/metadata"
)

// evaluationInputFeedbackKey is where closeout stores the evaluator-only part
// of a question's input (question id + follow-up exchanges) inside
// interview_qa.feedback, so an HR re-evaluation rebuilds the exact same
// request from the database (api-gateway report-reevaluation.service.ts).
const evaluationInputFeedbackKey = "evaluation_input"

// evaluationQARow is one question's evaluation input as stored in interview_qa.
// Both the closeout activity and the gateway re-evaluation build
// SessionEvaluationTurns from these rows with the same rules
// (buildSessionEvaluationTurns / buildEvaluationTurnsFromRows in TS); the
// golden fixture testdata/evaluation_input_golden.json pins them together.
type evaluationQARow struct {
	QuestionIndex    int              `json:"question_index"`
	QuestionText     string           `json:"question_text"`
	AnswerText       string           `json:"answer_text"`
	ExpectedConcepts []string         `json:"expected_concepts"`
	Feedback         json.RawMessage  `json:"feedback"`
	Corrected        bool             `json:"corrected"`
	questionID       string           // from feedback.evaluation_input or the workflow
	exchanges        []AnswerExchange // from feedback.evaluation_input or the workflow
	sttSegments      []sttSegment     // from feedback.stt.segments
}

type sttSegment struct {
	Text          string `json:"text"`
	LowConfidence bool   `json:"lowConfidence"`
}

type evaluationInputFeedback struct {
	QuestionID string           `json:"questionId,omitempty"`
	Exchanges  []AnswerExchange `json:"exchanges,omitempty"`
}

type rowFeedback struct {
	EvaluationInput *evaluationInputFeedback `json:"evaluation_input"`
	STT             *struct {
		Segments []sttSegment `json:"segments"`
	} `json:"stt"`
}

// decodeFeedback fills the derived fields from the feedback JSON.
func (row *evaluationQARow) decodeFeedback() {
	if len(row.Feedback) == 0 {
		return
	}
	var fb rowFeedback
	if err := json.Unmarshal(row.Feedback, &fb); err != nil {
		return
	}
	if fb.EvaluationInput != nil {
		row.questionID = strings.TrimSpace(fb.EvaluationInput.QuestionID)
		row.exchanges = fb.EvaluationInput.Exchanges
	}
	if fb.STT != nil {
		row.sttSegments = fb.STT.Segments
	}
}

// buildSessionEvaluationTurns is the canonical row → request mapping.
// Rules (mirrored in TS): index > 0 only, ascending; question id falls back to
// hr-q-N; texts trimmed; empty concepts dropped; exchanges without prompt and
// answer dropped; low-confidence spans omitted once HR corrected the text.
func buildSessionEvaluationTurns(rows []evaluationQARow, expectedAnswers map[int]string) []*pb.SessionEvaluationTurn {
	sorted := make([]evaluationQARow, 0, len(rows))
	for _, row := range rows {
		if row.QuestionIndex > 0 {
			sorted = append(sorted, row)
		}
	}
	sort.SliceStable(sorted, func(i, j int) bool { return sorted[i].QuestionIndex < sorted[j].QuestionIndex })

	turns := make([]*pb.SessionEvaluationTurn, 0, len(sorted))
	for _, row := range sorted {
		questionID := row.questionID
		if questionID == "" {
			questionID = fmt.Sprintf("hr-q-%d", row.QuestionIndex)
		}
		concepts := []string{}
		for _, c := range row.ExpectedConcepts {
			if c = strings.TrimSpace(c); c != "" {
				concepts = append(concepts, c)
			}
		}
		exchanges := []*pb.SessionEvaluationExchange{}
		for _, ex := range row.exchanges {
			prompt, answer := strings.TrimSpace(ex.Prompt), strings.TrimSpace(ex.Answer)
			if prompt == "" && answer == "" {
				continue
			}
			kind := strings.TrimSpace(ex.Kind)
			if kind == "" {
				kind = "main"
			}
			exchanges = append(exchanges, &pb.SessionEvaluationExchange{Kind: kind, Prompt: prompt, Answer: answer})
		}
		lowConfidence := []string{}
		if !row.Corrected {
			seen := map[string]bool{}
			for _, seg := range row.sttSegments {
				text := strings.TrimSpace(seg.Text)
				if !seg.LowConfidence || text == "" || seen[text] {
					continue
				}
				seen[text] = true
				lowConfidence = append(lowConfidence, text)
			}
		}
		turns = append(turns, &pb.SessionEvaluationTurn{
			QuestionIndex:         int32(row.QuestionIndex),
			QuestionId:            questionID,
			QuestionText:          strings.TrimSpace(row.QuestionText),
			AnswerText:            strings.TrimSpace(row.AnswerText),
			ExpectedConcepts:      concepts,
			ExpectedAnswer:        strings.TrimSpace(expectedAnswers[row.QuestionIndex]),
			Exchanges:             exchanges,
			LowConfidenceSegments: lowConfidence,
			AnswerCorrected:       row.Corrected,
		})
	}
	return turns
}

// mergeEvaluationRows overlays the database rows onto the workflow's turns.
// The database wins for texts it holds (offline STT / HR corrections, STT
// confidence); the workflow supplies question ids, exchanges and questions
// that have no row yet. The result is what persistEvaluationInput stores, so
// a later re-evaluation reading only the database gets the same rows.
func mergeEvaluationRows(turns []SessionEvaluationTurn, dbRows []evaluationQARow) []evaluationQARow {
	byIndex := map[int]*evaluationQARow{}
	order := []int{}
	for i := range dbRows {
		row := dbRows[i]
		row.decodeFeedback()
		if _, ok := byIndex[row.QuestionIndex]; !ok {
			order = append(order, row.QuestionIndex)
		}
		byIndex[row.QuestionIndex] = &row
	}
	for _, t := range turns {
		row, ok := byIndex[t.QuestionIndex]
		if !ok {
			row = &evaluationQARow{QuestionIndex: t.QuestionIndex}
			byIndex[t.QuestionIndex] = row
			order = append(order, t.QuestionIndex)
		}
		if strings.TrimSpace(row.QuestionText) == "" {
			row.QuestionText = t.QuestionText
		}
		if strings.TrimSpace(row.AnswerText) == "" {
			row.AnswerText = t.AnswerText
		}
		if len(row.ExpectedConcepts) == 0 {
			row.ExpectedConcepts = append([]string(nil), t.ExpectedConcepts...)
		}
		if id := strings.TrimSpace(t.QuestionID); id != "" {
			row.questionID = id
		}
		if len(t.Exchanges) > 0 {
			row.exchanges = append([]AnswerExchange(nil), t.Exchanges...)
		}
	}
	out := make([]evaluationQARow, 0, len(order))
	for _, idx := range order {
		out = append(out, *byIndex[idx])
	}
	return out
}

func loadEvaluationRows(ctx context.Context, db *sql.DB, sessionID string) ([]evaluationQARow, error) {
	rows, err := db.QueryContext(ctx, `
		SELECT question_index, COALESCE(question_text, ''), COALESCE(answer_text, ''),
		       COALESCE(expected_concepts::text, '[]'), COALESCE(feedback::text, '{}'),
		       answer_text_corrected_at IS NOT NULL
		FROM interview_qa
		WHERE session_id = $1 AND question_index > 0
		ORDER BY question_index
	`, sessionID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []evaluationQARow
	for rows.Next() {
		var row evaluationQARow
		var concepts, feedback string
		if err := rows.Scan(&row.QuestionIndex, &row.QuestionText, &row.AnswerText, &concepts, &feedback, &row.Corrected); err != nil {
			return nil, err
		}
		_ = json.Unmarshal([]byte(concepts), &row.ExpectedConcepts)
		row.Feedback = json.RawMessage(feedback)
		out = append(out, row)
	}
	return out, rows.Err()
}

// persistEvaluationInput makes the database hold everything the request was
// built from: a row per asked question (unanswered ones included) and the
// evaluator-only input under feedback.evaluation_input. Best-effort: a
// failure only means a later re-evaluation may see less context.
func persistEvaluationInput(ctx context.Context, db *sql.DB, sessionID string, rows []evaluationQARow) {
	for _, row := range rows {
		payload, err := json.Marshal(evaluationInputFeedback{QuestionID: row.questionID, Exchanges: row.exchanges})
		if err != nil {
			continue
		}
		questionText := strings.TrimSpace(row.QuestionText)
		if questionText == "" {
			questionText = row.questionID
		}
		if _, err := db.ExecContext(ctx, `
			INSERT INTO interview_qa (session_id, question_index, question_text, feedback)
			VALUES ($1, $2, $3, jsonb_build_object('`+evaluationInputFeedbackKey+`', $4::jsonb))
			ON CONFLICT (session_id, question_index) DO UPDATE SET
				question_text = CASE
					WHEN NULLIF(BTRIM(COALESCE(interview_qa.question_text, '')), '') IS NULL
					THEN EXCLUDED.question_text
					ELSE interview_qa.question_text
				END,
				feedback = COALESCE(interview_qa.feedback, '{}'::jsonb)
					|| jsonb_build_object('`+evaluationInputFeedbackKey+`', $4::jsonb)
		`, sessionID, row.QuestionIndex, questionText, string(payload)); err != nil {
			log.Printf("[EvaluateSession] persist evaluation input failed: session=%s q=%d err=%v",
				sessionID, row.QuestionIndex, err)
		}
	}
}

// EvaluateSession runs one holistic pass over the full transcript. The request
// is built from interview_qa (merged with the workflow's turns and persisted
// first), which is exactly what the gateway re-evaluation reads later.
func (a *InterviewActivities) EvaluateSession(ctx context.Context, input EvaluateSessionInput) (*SessionEvaluationResult, error) {
	ctx, span := tracing.StartActivitySpan(ctx, "workflow.activity.evaluate_session", input.SessionID)
	defer span.End()

	jdText := ""
	hydrated, herr := HydrateSessionContext(ctx, input.JDID, "", input.SessionID, 0)
	if herr == nil && hydrated != nil {
		jdText = hydrated.JobDescriptionText
	}

	var dbRows []evaluationQARow
	if input.SessionID != "" {
		if db, err := getHydrateDB(); err == nil && db != nil {
			if loaded, lerr := loadEvaluationRows(ctx, db, input.SessionID); lerr == nil {
				dbRows = loaded
				merged := mergeEvaluationRows(input.Turns, dbRows)
				persistEvaluationInput(ctx, db, input.SessionID, merged)
			} else {
				log.Printf("[EvaluateSession] load interview_qa failed: session=%s err=%v", input.SessionID, lerr)
			}
		}
	}
	rows := mergeEvaluationRows(input.Turns, dbRows)

	// Expected answers come only from the campaign / invite snapshot (the same
	// source the gateway re-evaluation reads), never from the caller.
	expected := map[int]string{}
	for _, row := range rows {
		if idxHydrated, hErr := HydrateSessionContext(ctx, input.JDID, "", input.SessionID, row.QuestionIndex); hErr == nil && idxHydrated != nil {
			expected[row.QuestionIndex] = idxHydrated.ExpectedAnswer
		}
	}

	req := &pb.SessionEvaluationRequest{
		SessionId:          input.SessionID,
		JobDescriptionText: jdText,
		Turns:              buildSessionEvaluationTurns(rows, expected),
		LanguagePreference: input.LanguagePreference,
	}
	md := buildBilingualMetadata(input.LanguagePreference, "", false, nil)
	resp, err := callAIService(ctx, span, "EvaluateSession", evalCallDeadline, func(callCtx context.Context) (*pb.SessionEvaluationResponse, error) {
		callCtx = metadata.NewOutgoingContext(callCtx, md)
		return a.aiClient.EvaluateSession(callCtx, req)
	})
	if err != nil {
		span.RecordError(err)
		span.SetStatus(codes.Error, "EvaluateSession failed")
		return nil, err
	}

	span.SetStatus(codes.Ok, "")
	return sessionEvaluationResultFromPB(resp), nil
}

func sessionEvaluationResultFromPB(resp *pb.SessionEvaluationResponse) *SessionEvaluationResult {
	coverage := make([]CoverageItem, 0, len(resp.GetCoverage()))
	for _, item := range resp.GetCoverage() {
		coverage = append(coverage, CoverageItem{
			Concept:               item.GetConcept(),
			Status:                item.GetStatus(),
			Quote:                 item.GetQuote(),
			SourceQuestionIndex:   int(item.GetSourceQuestionIndex()),
			AssignedQuestionIndex: int(item.GetAssignedQuestionIndex()),
			StartMs:               item.GetStartMs(),
			EndMs:                 item.GetEndMs(),
		})
	}
	perQ := make([]EvaluationRecord, 0, len(resp.GetPerQuestion()))
	for _, pq := range resp.GetPerQuestion() {
		perQ = append(perQ, EvaluationRecord{
			QuestionID:             pq.GetQuestionId(),
			QuestionIndex:          int(pq.GetQuestionIndex()),
			Score:                  pq.GetScore(),
			AnswerSummary:          pq.GetAnswerSummary(),
			ExpectedAnswerFit:      pq.GetExpectedAnswerFit(),
			SemanticMatch:          semanticMatchToMap(pq.GetSemanticMatch()),
			Strengths:              pq.GetStrengths(),
			Weaknesses:             pq.GetWeaknesses(),
			ImprovementSuggestions: pq.GetImprovementSuggestions(),
		})
	}
	return &SessionEvaluationResult{
		OverallScore:        resp.GetOverallScore(),
		PerformanceRating:   resp.GetPerformanceRating(),
		SummaryText:         resp.GetSummaryText(),
		Strengths:           resp.GetStrengths(),
		AreasForImprovement: resp.GetAreasForImprovement(),
		Recommendations:     resp.GetRecommendations(),
		Coverage:            coverage,
		PerQuestion:         perQ,
	}
}
