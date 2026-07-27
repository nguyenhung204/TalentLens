package workflow

import (
	"context"
	"database/sql"
	"encoding/json"
	"fmt"
	"log"
	"os"
	"sync"

	_ "github.com/lib/pq"
)

var (
	hydrateDBOnce sync.Once
	hydrateDB     *sql.DB
	hydrateDBErr  error
)

func getHydrateDB() (*sql.DB, error) {
	hydrateDBOnce.Do(func() {
		dsn := os.Getenv("DATABASE_URL")
		if dsn == "" {
			host := envOr("DB_HOST", "postgres")
			port := envOr("DB_PORT", "5432")
			user := envOr("DB_USER", "interview")
			pass := envOr("DB_PASSWORD", "interview_secret")
			name := envOr("DB_NAME", "interview_platform")
			dsn = fmt.Sprintf("postgres://%s:%s@%s:%s/%s?sslmode=disable", user, pass, host, port, name)
		}
		hydrateDB, hydrateDBErr = sql.Open("postgres", dsn)
		if hydrateDBErr != nil {
			return
		}
		hydrateDBErr = hydrateDB.Ping()
	})
	return hydrateDB, hydrateDBErr
}

func envOr(key, fallback string) string {
	if v := os.Getenv(key); v != "" {
		return v
	}
	return fallback
}

// HydratedContext holds JD/CV text loaded from Postgres for AI calls.
type HydratedContext struct {
	JobDescriptionText string
	Competencies       []string
	CvDataJSON         string
	ExpectedAnswer     string
	QuestionText       string
	QuestionSource     string
}

// PrescribedBankIndex maps a workflow QuestionIndex to a 0-based campaign /
// invite questions_snapshot index.
//
// The interview workflow reserves QuestionIndex 0 for the greeting turn and
// starts real questions at 1. Prescribed questions are stored 0-based, so
// workflow index N (N >= 1) loads bank item N-1. Index 0 (greeting) has no
// prescribed question.
func PrescribedBankIndex(questionIndex int) (bankIndex int, ok bool) {
	if questionIndex <= 0 {
		return 0, false
	}
	return questionIndex - 1, true
}

// CountPrescribedQuestions returns how many HR/campaign questions are bound to
// the session (invite snapshot preferred, else live campaign_questions).
// Returns 0 when unknown / empty so callers can keep DefaultMaxQuestions.
func CountPrescribedQuestions(ctx context.Context, sessionID string) (int, error) {
	if sessionID == "" {
		return 0, nil
	}
	db, err := getHydrateDB()
	if err != nil {
		return 0, err
	}

	var snapshot []byte
	err = db.QueryRowContext(ctx, `
		SELECT COALESCE(i.questions_snapshot, '[]'::jsonb)
		FROM interview_sessions s
		JOIN invites i ON i.id = s.invite_id
		WHERE s.id = $1
	`, sessionID).Scan(&snapshot)
	if err == nil && len(snapshot) > 0 && string(snapshot) != "[]" && string(snapshot) != "null" {
		var items []json.RawMessage
		if json.Unmarshal(snapshot, &items) == nil && len(items) > 0 {
			return len(items), nil
		}
	}

	var count int
	err = db.QueryRowContext(ctx, `
		SELECT COUNT(*)::int
		FROM interview_sessions s
		JOIN campaign_questions cq ON cq.campaign_id = s.campaign_id
		WHERE s.id = $1
	`, sessionID).Scan(&count)
	if err != nil {
		if err == sql.ErrNoRows {
			return 0, nil
		}
		return 0, err
	}
	return count, nil
}

// HydrateSessionContext loads JD text, competencies, CV structured data, and
// optional campaign question for the given session / indices.
func HydrateSessionContext(ctx context.Context, jdID, cvID, sessionID string, questionIndex int) (*HydratedContext, error) {
	db, err := getHydrateDB()
	if err != nil {
		log.Printf("hydrate DB unavailable: %v", err)
		return &HydratedContext{}, nil // soft-fail: AI still runs without context
	}

	out := &HydratedContext{}

	if jdID != "" {
		var text string
		var comps []byte
		err := db.QueryRowContext(ctx,
			`SELECT description_text, COALESCE(competencies::text, '[]') FROM job_descriptions WHERE id = $1`,
			jdID,
		).Scan(&text, &comps)
		if err == nil {
			out.JobDescriptionText = text
			var list []string
			if json.Unmarshal(comps, &list) == nil {
				out.Competencies = list
			} else {
				// competencies may be object — keep raw as single note
				out.Competencies = []string{string(comps)}
			}
		} else if err != sql.ErrNoRows {
			log.Printf("hydrate JD failed: %v", err)
		}
	}

	if cvID != "" {
		var raw []byte
		err := db.QueryRowContext(ctx,
			`SELECT COALESCE(structured_data::text, '{}') FROM cv_documents WHERE id = $1`,
			cvID,
		).Scan(&raw)
		if err == nil {
			out.CvDataJSON = string(raw)
		} else if err != sql.ErrNoRows {
			// fallback cache table
			_ = db.QueryRowContext(ctx,
				`SELECT COALESCE(structured_data::text, '{}') FROM cv_structured_data WHERE file_id = $1`,
				cvID,
			).Scan(&raw)
			if len(raw) > 0 {
				out.CvDataJSON = string(raw)
			}
		}
	}

	bankIndex, hasBank := PrescribedBankIndex(questionIndex)
	if sessionID != "" && hasBank {
		loaded := false
		var snapshot []byte
		err := db.QueryRowContext(ctx, `
			SELECT COALESCE(i.questions_snapshot, '[]'::jsonb)
			FROM interview_sessions s
			JOIN invites i ON i.id = s.invite_id
			WHERE s.id = $1
		`, sessionID).Scan(&snapshot)
		if err == nil && len(snapshot) > 0 && string(snapshot) != "[]" && string(snapshot) != "null" {
			var items []struct {
				QuestionText   string `json:"question_text"`
				ExpectedAnswer string `json:"expected_answer"`
				Source         string `json:"source"`
				SortOrder      int    `json:"sort_order"`
			}
			if json.Unmarshal(snapshot, &items) == nil && bankIndex < len(items) {
				item := items[bankIndex]
				out.QuestionText = item.QuestionText
				out.ExpectedAnswer = item.ExpectedAnswer
				out.QuestionSource = item.Source
				loaded = true
			}
		}

		if !loaded {
			var qText, expected, source sql.NullString
			err := db.QueryRowContext(ctx, `
				SELECT cq.question_text, cq.expected_answer, cq.source
				FROM interview_sessions s
				JOIN campaign_questions cq ON cq.campaign_id = s.campaign_id
				WHERE s.id = $1
				ORDER BY cq.sort_order ASC, cq.created_at ASC
				OFFSET $2 LIMIT 1
			`, sessionID, bankIndex).Scan(&qText, &expected, &source)
			if err == nil {
				out.QuestionText = qText.String
				out.ExpectedAnswer = expected.String
				out.QuestionSource = source.String
			}
		}
	}

	return out, nil
}
