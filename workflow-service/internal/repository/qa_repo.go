package repository

import (
	"context"
)

// EvaluationInputFeedbackKey is where closeout stores the evaluator-only part
// of a question's input inside interview_qa.feedback.
const EvaluationInputFeedbackKey = "evaluation_input"

// OfflineReadiness is the aggregate used to decide whether the offline
// transcript pass is finished for a session.
type OfflineReadiness struct {
	WithAudio      int
	Decided        int
	RichMediaReady bool
}

// AnswerRow is the stored answer of one interview_qa row.
type AnswerRow struct {
	QuestionIndex int
	Text          string
	AudioPath     string
}

// EvaluationQARow is one interview_qa row as read for session evaluation.
// ExpectedConceptsJSON and FeedbackJSON are raw JSON text.
type EvaluationQARow struct {
	QuestionIndex        int
	QuestionText         string
	AnswerText           string
	ExpectedConceptsJSON string
	FeedbackJSON         string
	Corrected            bool
}

// OfflineReadiness reports media readiness and offline transcript decisions.
func (p *Postgres) OfflineReadiness(ctx context.Context, sessionID string) (OfflineReadiness, error) {
	db, err := p.db()
	if err != nil {
		return OfflineReadiness{}, err
	}
	var r OfflineReadiness
	err = db.QueryRowContext(ctx, `
		SELECT
		  COUNT(*) FILTER (
		    WHERE NULLIF(BTRIM(answer_audio_path), '') IS NOT NULL
		  ),
		  COUNT(*) FILTER (
		    WHERE NULLIF(BTRIM(answer_audio_path), '') IS NOT NULL
		      AND COALESCE(feedback->>'transcript_source', '') IN ('offline', 'live_kept', 'offline_failed', 'llm_adjudicated')
		  ),
			EXISTS (
				SELECT 1 FROM interview_pip_media
				WHERE session_id = $1 AND status = 'ready'
			)
		FROM interview_qa
		WHERE session_id = $1
	`, sessionID).Scan(&r.WithAudio, &r.Decided, &r.RichMediaReady)
	return r, err
}

// ListAnswers returns the stored answer text/audio path of every row of the session.
func (p *Postgres) ListAnswers(ctx context.Context, sessionID string) ([]AnswerRow, error) {
	db, err := p.db()
	if err != nil {
		return nil, err
	}
	rows, err := db.QueryContext(ctx, `
		SELECT question_index, COALESCE(answer_text, ''), COALESCE(answer_audio_path, '')
		FROM interview_qa
		WHERE session_id = $1
	`, sessionID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []AnswerRow
	for rows.Next() {
		var r AnswerRow
		if err := rows.Scan(&r.QuestionIndex, &r.Text, &r.AudioPath); err != nil {
			return nil, err
		}
		out = append(out, r)
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	return out, nil
}

// AppendCrossAnswer appends an overlap excerpt onto answer_text of a prior index.
func (p *Postgres) AppendCrossAnswer(ctx context.Context, sessionID string, questionIndex int, excerpt string) error {
	db, err := p.db()
	if err != nil {
		return err
	}
	_, err = db.ExecContext(ctx, `
		UPDATE interview_qa
		SET answer_text = CASE
			WHEN NULLIF(BTRIM(COALESCE(answer_text, '')), '') IS NULL THEN $3
			WHEN answer_text = $3
			  OR RIGHT(answer_text, LENGTH($3) + 1) = E'\n' || $3
			THEN answer_text
			ELSE answer_text || E'\n' || $3
		END
		WHERE session_id = $1 AND question_index = $2
	`, sessionID, questionIndex, excerpt)
	return err
}

// UpsertExpectedConcepts writes the GenerateQuestion rubric (JSON text) onto
// interview_qa without overwriting existing concepts or question text.
func (p *Postgres) UpsertExpectedConcepts(ctx context.Context, sessionID string, questionIndex int, questionText, conceptsJSON string) error {
	db, err := p.db()
	if err != nil {
		return err
	}
	_, err = db.ExecContext(ctx, `
		INSERT INTO interview_qa (session_id, question_index, question_text, expected_concepts)
		VALUES ($1, $2, $3, $4::jsonb)
		ON CONFLICT (session_id, question_index)
		DO UPDATE SET
			expected_concepts = CASE
				WHEN interview_qa.expected_concepts IS NULL
				  OR interview_qa.expected_concepts = '[]'::jsonb
				THEN EXCLUDED.expected_concepts
				ELSE interview_qa.expected_concepts
			END,
			question_text = CASE
				WHEN NULLIF(BTRIM(COALESCE(interview_qa.question_text, '')), '') IS NULL
				THEN EXCLUDED.question_text
				ELSE interview_qa.question_text
			END
	`, sessionID, questionIndex, questionText, conceptsJSON)
	return err
}

// LoadEvaluationRows reads the evaluation input rows (question_index > 0).
func (p *Postgres) LoadEvaluationRows(ctx context.Context, sessionID string) ([]EvaluationQARow, error) {
	db, err := p.db()
	if err != nil {
		return nil, err
	}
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
	var out []EvaluationQARow
	for rows.Next() {
		var r EvaluationQARow
		if err := rows.Scan(&r.QuestionIndex, &r.QuestionText, &r.AnswerText, &r.ExpectedConceptsJSON, &r.FeedbackJSON, &r.Corrected); err != nil {
			return nil, err
		}
		out = append(out, r)
	}
	return out, rows.Err()
}

// UpsertEvaluationInput stores the evaluator-only input (JSON text) under
// feedback.evaluation_input, creating the row when missing.
func (p *Postgres) UpsertEvaluationInput(ctx context.Context, sessionID string, questionIndex int, questionText, payloadJSON string) error {
	db, err := p.db()
	if err != nil {
		return err
	}
	_, err = db.ExecContext(ctx, `
			INSERT INTO interview_qa (session_id, question_index, question_text, feedback)
			VALUES ($1, $2, $3, jsonb_build_object('`+EvaluationInputFeedbackKey+`', $4::jsonb))
			ON CONFLICT (session_id, question_index) DO UPDATE SET
				question_text = CASE
					WHEN NULLIF(BTRIM(COALESCE(interview_qa.question_text, '')), '') IS NULL
					THEN EXCLUDED.question_text
					ELSE interview_qa.question_text
				END,
				feedback = COALESCE(interview_qa.feedback, '{}'::jsonb)
					|| jsonb_build_object('`+EvaluationInputFeedbackKey+`', $4::jsonb)
		`, sessionID, questionIndex, questionText, payloadJSON)
	return err
}
