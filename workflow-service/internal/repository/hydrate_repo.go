package repository

import (
	"context"
	"database/sql"
	"strings"
)

// CampaignQuestion is one HR/campaign question row.
type CampaignQuestion struct {
	Text           string
	ExpectedAnswer string
	Source         string
}

// JobDescription returns the JD text and the raw competencies JSON text.
// found is false (with a nil error) when no row matches.
func (p *Postgres) JobDescription(ctx context.Context, jdID string) (text string, competencies []byte, found bool, err error) {
	db, err := p.db()
	if err != nil {
		return "", nil, false, err
	}
	err = db.QueryRowContext(ctx,
		`SELECT description_text, COALESCE(competencies::text, '[]') FROM job_descriptions WHERE id = $1`,
		jdID,
	).Scan(&text, &competencies)
	if err == sql.ErrNoRows {
		return "", nil, false, nil
	}
	if err != nil {
		return "", nil, false, err
	}
	return text, competencies, true, nil
}

// CVStructuredData returns cv_documents.structured_data as JSON text.
// found is false (with a nil error) when no row matches.
func (p *Postgres) CVStructuredData(ctx context.Context, cvID string) (raw []byte, found bool, err error) {
	db, err := p.db()
	if err != nil {
		return nil, false, err
	}
	err = db.QueryRowContext(ctx,
		`SELECT COALESCE(structured_data::text, '{}') FROM cv_documents WHERE id = $1`,
		cvID,
	).Scan(&raw)
	if err == sql.ErrNoRows {
		return nil, false, nil
	}
	if err != nil {
		return nil, false, err
	}
	return raw, true, nil
}

// CVStructuredDataFallback reads the cv_structured_data cache table. Any
// failure (including no row) yields empty data: it is a best-effort fallback.
func (p *Postgres) CVStructuredDataFallback(ctx context.Context, cvID string) []byte {
	db, err := p.db()
	if err != nil {
		return nil
	}
	var raw []byte
	_ = db.QueryRowContext(ctx,
		`SELECT COALESCE(structured_data::text, '{}') FROM cv_structured_data WHERE file_id = $1`,
		cvID,
	).Scan(&raw)
	return raw
}

// QuestionsSnapshot returns the invite questions_snapshot JSON of the session
// (the literal '[]' when the invite has none). A missing session is an error
// (sql.ErrNoRows), matching the original query.
func (p *Postgres) QuestionsSnapshot(ctx context.Context, sessionID string) ([]byte, error) {
	db, err := p.db()
	if err != nil {
		return nil, err
	}
	var snapshot []byte
	err = db.QueryRowContext(ctx, `
		SELECT COALESCE(i.questions_snapshot, '[]'::jsonb)
		FROM interview_sessions s
		JOIN invites i ON i.id = s.invite_id
		WHERE s.id = $1
	`, sessionID).Scan(&snapshot)
	return snapshot, err
}

// CountCampaignQuestions counts the live campaign_questions bound to the session.
func (p *Postgres) CountCampaignQuestions(ctx context.Context, sessionID string) (int, error) {
	db, err := p.db()
	if err != nil {
		return 0, err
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

// CampaignQuestionAt returns the campaign question at the 0-based offset.
// found is false (with a nil error) when there is no such row.
func (p *Postgres) CampaignQuestionAt(ctx context.Context, sessionID string, offset int) (q CampaignQuestion, found bool, err error) {
	db, err := p.db()
	if err != nil {
		return CampaignQuestion{}, false, err
	}
	var qText, expected, source sql.NullString
	err = db.QueryRowContext(ctx, `
				SELECT cq.question_text, cq.expected_answer, cq.source
				FROM interview_sessions s
				JOIN campaign_questions cq ON cq.campaign_id = s.campaign_id
				WHERE s.id = $1
				ORDER BY cq.sort_order ASC, cq.created_at ASC
				OFFSET $2 LIMIT 1
			`, sessionID, offset).Scan(&qText, &expected, &source)
	if err == sql.ErrNoRows {
		return CampaignQuestion{}, false, nil
	}
	if err != nil {
		return CampaignQuestion{}, false, err
	}
	return CampaignQuestion{Text: qText.String, ExpectedAnswer: expected.String, Source: source.String}, true, nil
}

// GreetingContext returns the company (organizations.name) and position
// (job_descriptions.title, else campaigns.title) shown in the interview
// greeting. Either may be empty; found is false (with a nil error) when the
// session does not exist.
func (p *Postgres) GreetingContext(ctx context.Context, sessionID string) (companyName, positionTitle string, found bool, err error) {
	db, err := p.db()
	if err != nil {
		return "", "", false, err
	}
	var company, jdTitle, campaignTitle sql.NullString
	err = db.QueryRowContext(ctx, `
			SELECT o.name, jd.title, c.title
			FROM interview_sessions s
			LEFT JOIN campaigns c ON c.id = s.campaign_id
			LEFT JOIN organizations o ON o.id = c.organization_id
			LEFT JOIN job_descriptions jd ON jd.id = s.job_description_id
			WHERE s.id = $1
		`, sessionID).Scan(&company, &jdTitle, &campaignTitle)
	if err == sql.ErrNoRows {
		return "", "", false, nil
	}
	if err != nil {
		return "", "", false, err
	}
	position := strings.TrimSpace(jdTitle.String)
	if position == "" {
		position = strings.TrimSpace(campaignTitle.String)
	}
	return strings.TrimSpace(company.String), position, true, nil
}
