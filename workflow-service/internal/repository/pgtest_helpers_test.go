package repository

// Real-PostgreSQL harness for the repository package (job 002, D2).
//
// Gate: TEST_DATABASE_URL only. No value -> every TestPG* skips. A database
// whose name does not end in "_test" fails the test BEFORE any connection is
// opened, so the dev database (interview_platform, port 5432) can never be
// touched. DATABASE_URL is never read: it is SET (per test, via t.Setenv) to
// the gated URL because Postgres.db() builds its DSN from dbconfig.DSN().
//
// Local (Windows, no cgo): `cd api-gateway && npm run pg:up` starts the
// throwaway container on 127.0.0.1:55432 with docker/init-db applied, then
//   TEST_DATABASE_URL=postgres://test:test@127.0.0.1:55432/interview_test?sslmode=disable \
//   go test ./internal/repository -run PG -count=1
// CI adds -race. Do not run at the same time as `npm run test:pg` (same DB).
//
// Every test starts from resetTables (TRUNCATE ... RESTART IDENTITY CASCADE of
// the business tables + DELETE of the users it seeded), so two consecutive
// runs are green and no fixture leaks between tests. Rows are seeded through
// the real foreign keys (user -> job_description -> session -> qa, ...);
// session_replication_role=replica is NOT used.

import (
	"context"
	"database/sql"
	"fmt"
	"net/url"
	"os"
	"strings"
	"testing"
	"time"

	"github.com/google/uuid"
)

const testUserEmailDomain = "@gotest.dev"

// pgTestTables lists the business tables wiped before every test. CASCADE
// also empties every table that references them (media manifests, outbox,
// organisation members, ...). `users` is deliberately absent: init-db seeds
// the system template owner there and api-gateway's pg tests keep it too.
var pgTestTables = []string{
	"interview_qa",
	"interview_pip_media",
	"interview_sessions",
	"invites",
	"campaign_questions",
	"campaigns",
	"candidates",
	"organizations",
	"cv_structured_data",
	"cv_documents",
	"job_descriptions",
	"audit_logs",
}

// testDatabaseName extracts the database name from a Postgres URL and
// rejects anything that does not end in "_test".
func testDatabaseName(raw string) (string, error) {
	u, err := url.Parse(raw)
	if err != nil {
		return "", fmt.Errorf("TEST_DATABASE_URL is not a valid URL: %w", err)
	}
	name := strings.TrimPrefix(u.Path, "/")
	if name == "" {
		return "", fmt.Errorf("TEST_DATABASE_URL has no database name")
	}
	if !strings.HasSuffix(name, "_test") {
		return "", fmt.Errorf("refusing database %q: TEST_DATABASE_URL must name a database ending in _test", name)
	}
	return name, nil
}

// openPG skips without TEST_DATABASE_URL, fails on a non-_test database
// (before any SQL), connects through the production Postgres type and
// returns it together with the raw pool for seeding. The schema is reset.
func openPG(t *testing.T) (*Postgres, *sql.DB) {
	t.Helper()
	raw := os.Getenv("TEST_DATABASE_URL")
	if raw == "" {
		t.Skip("skipping: TEST_DATABASE_URL not set (cd api-gateway && npm run pg:up; see pgtest_helpers_test.go)")
	}
	wantName, err := testDatabaseName(raw)
	if err != nil {
		t.Fatal(err)
	}
	// Postgres.db() reads dbconfig.DSN(), which prefers DATABASE_URL: point it
	// at the gated test URL for the duration of this test only.
	t.Setenv("DATABASE_URL", raw)
	old := RetryInterval
	RetryInterval = 0
	t.Cleanup(func() { RetryInterval = old })

	p := NewPostgres()
	db, err := p.db()
	if err != nil {
		t.Fatalf("connect to TEST_DATABASE_URL: %v", err)
	}
	t.Cleanup(func() { _ = db.Close() })

	var gotName string
	if err := db.QueryRowContext(context.Background(), `SELECT current_database()`).Scan(&gotName); err != nil {
		t.Fatalf("current_database: %v", err)
	}
	if gotName != wantName || !strings.HasSuffix(gotName, "_test") {
		t.Fatalf("connected to database %q, want %q (must end in _test)", gotName, wantName)
	}
	resetTables(t, db)
	return p, db
}

// resetTables wipes the business tables and the users seeded by these tests.
func resetTables(t *testing.T, db *sql.DB) {
	t.Helper()
	ctx := context.Background()
	if _, err := db.ExecContext(ctx, `TRUNCATE TABLE `+strings.Join(pgTestTables, ", ")+` RESTART IDENTITY CASCADE`); err != nil {
		t.Fatalf("resetTables truncate: %v", err)
	}
	if _, err := db.ExecContext(ctx, `DELETE FROM users WHERE email LIKE $1`, "%"+testUserEmailDomain); err != nil {
		t.Fatalf("resetTables users: %v", err)
	}
}

func mustExec(t *testing.T, db *sql.DB, query string, args ...interface{}) {
	t.Helper()
	if _, err := db.ExecContext(context.Background(), query, args...); err != nil {
		t.Fatalf("exec %q: %v", firstLine(query), err)
	}
}

func scanOne[T any](t *testing.T, db *sql.DB, query string, args ...interface{}) T {
	t.Helper()
	var v T
	if err := db.QueryRowContext(context.Background(), query, args...).Scan(&v); err != nil {
		t.Fatalf("query %q: %v", firstLine(query), err)
	}
	return v
}

func firstLine(s string) string {
	s = strings.TrimSpace(s)
	if i := strings.IndexByte(s, '\n'); i >= 0 {
		return s[:i]
	}
	return s
}

func nullString(s *string) interface{} {
	if s == nil {
		return nil
	}
	return *s
}

func str(s string) *string { return &s }

// --- seed helpers: every row goes in through the real FK chain ---

func seedUser(t *testing.T, db *sql.DB) string {
	t.Helper()
	email := uuid.NewString() + testUserEmailDomain
	return scanOne[string](t, db,
		`INSERT INTO users (email, password_hash, roles) VALUES ($1, 'x', '{candidate}') RETURNING id::text`, email)
}

// seedJobDescription inserts a JD; competenciesJSON nil leaves the column NULL.
func seedJobDescription(t *testing.T, db *sql.DB, userID, text string, competenciesJSON *string) string {
	t.Helper()
	return scanOne[string](t, db, `
		INSERT INTO job_descriptions (user_id, title, description_text, competencies)
		VALUES ($1, 'JD', $2, $3::jsonb) RETURNING id::text`,
		userID, text, nullString(competenciesJSON))
}

// seedCVDocument inserts a cv_documents row; structuredJSON nil leaves it NULL.
func seedCVDocument(t *testing.T, db *sql.DB, userID string, structuredJSON *string) string {
	t.Helper()
	return scanOne[string](t, db, `
		INSERT INTO cv_documents (user_id, minio_path, file_size, structured_data)
		VALUES ($1, 'cv/test.pdf', 1, $2::jsonb) RETURNING id::text`,
		userID, nullString(structuredJSON))
}

func seedCVStructuredData(t *testing.T, db *sql.DB, fileID, userID, structuredJSON string) {
	t.Helper()
	mustExec(t, db, `
		INSERT INTO cv_structured_data (file_id, user_id, structured_data)
		VALUES ($1, $2, $3::jsonb)`, fileID, userID, structuredJSON)
}

// sessionSeed carries the optional columns of an interview_sessions row.
type sessionSeed struct {
	Status          string
	DurationSeconds *int
	OverallScore    *float64
	CreatedAt       *time.Time
	CampaignID      *string
	InviteID        *string
}

func seedSession(t *testing.T, db *sql.DB, userID, jdID string, s sessionSeed) string {
	t.Helper()
	status := s.Status
	if status == "" {
		status = "created"
	}
	var createdAt interface{}
	if s.CreatedAt != nil {
		createdAt = *s.CreatedAt
	}
	var duration, score interface{}
	if s.DurationSeconds != nil {
		duration = *s.DurationSeconds
	}
	if s.OverallScore != nil {
		score = *s.OverallScore
	}
	return scanOne[string](t, db, `
		INSERT INTO interview_sessions
			(user_id, job_description_id, status, duration_seconds, overall_score, created_at, campaign_id, invite_id)
		VALUES ($1, $2, $3, $4, $5, COALESCE($6::timestamptz, NOW()), $7, $8)
		RETURNING id::text`,
		userID, jdID, status, duration, score, createdAt, nullString(s.CampaignID), nullString(s.InviteID))
}

// seedBasicSession seeds user -> job_description -> interview_session and
// returns the session id (the common fixture of the interview_qa tests).
func seedBasicSession(t *testing.T, db *sql.DB) string {
	t.Helper()
	userID := seedUser(t, db)
	jdID := seedJobDescription(t, db, userID, "jd text", nil)
	return seedSession(t, db, userID, jdID, sessionSeed{Status: "interviewing"})
}

// qaSeed carries the optional columns of an interview_qa row. ExpectedJSON nil
// keeps the schema default '[]' (the column is NOT NULL).
type qaSeed struct {
	Answer       *string
	AudioPath    *string
	FeedbackJSON *string
	ExpectedJSON *string
	CorrectedAt  *time.Time
}

func seedQA(t *testing.T, db *sql.DB, sessionID string, index int, questionText string, q qaSeed) {
	t.Helper()
	var corrected interface{}
	if q.CorrectedAt != nil {
		corrected = *q.CorrectedAt
	}
	mustExec(t, db, `
		INSERT INTO interview_qa
			(session_id, question_index, question_text, answer_text, answer_audio_path, feedback, expected_concepts, answer_text_corrected_at)
		VALUES ($1, $2, $3, $4, $5, $6::jsonb, COALESCE($7::jsonb, '[]'::jsonb), $8)`,
		sessionID, index, questionText, nullString(q.Answer), nullString(q.AudioPath),
		nullString(q.FeedbackJSON), nullString(q.ExpectedJSON), corrected)
}

func seedOrganization(t *testing.T, db *sql.DB) string {
	t.Helper()
	slug := "org-" + uuid.NewString()
	return scanOne[string](t, db,
		`INSERT INTO organizations (name, slug) VALUES ('Org', $1) RETURNING id::text`, slug)
}

func seedCampaign(t *testing.T, db *sql.DB, orgID, createdBy string) string {
	t.Helper()
	return scanOne[string](t, db, `
		INSERT INTO campaigns (organization_id, title, created_by)
		VALUES ($1, 'Campaign', $2) RETURNING id::text`, orgID, createdBy)
}

func seedCampaignQuestion(t *testing.T, db *sql.DB, campaignID string, sortOrder int, text, expected, source string, createdAt time.Time) string {
	t.Helper()
	return scanOne[string](t, db, `
		INSERT INTO campaign_questions (campaign_id, question_text, expected_answer, source, sort_order, created_at)
		VALUES ($1, $2, $3, $4, $5, $6) RETURNING id::text`,
		campaignID, text, expected, source, sortOrder, createdAt)
}

func seedCandidate(t *testing.T, db *sql.DB, orgID string) string {
	t.Helper()
	email := uuid.NewString() + testUserEmailDomain
	return scanOne[string](t, db, `
		INSERT INTO candidates (organization_id, email, full_name)
		VALUES ($1, $2, 'Candidate') RETURNING id::text`, orgID, email)
}

// seedInvite inserts an invite; snapshotJSON nil keeps the schema default '[]'.
func seedInvite(t *testing.T, db *sql.DB, campaignID, candidateID string, snapshotJSON *string) string {
	t.Helper()
	token := strings.ReplaceAll(uuid.NewString(), "-", "")
	return scanOne[string](t, db, `
		INSERT INTO invites (campaign_id, candidate_id, token, expires_at, questions_snapshot)
		VALUES ($1, $2, $3, NOW() + INTERVAL '1 day', COALESCE($4::jsonb, '[]'::jsonb)) RETURNING id::text`,
		campaignID, candidateID, token, nullString(snapshotJSON))
}

func seedPipMedia(t *testing.T, db *sql.DB, sessionID, status string) {
	t.Helper()
	mustExec(t, db, `
		INSERT INTO interview_pip_media (session_id, minio_path, status)
		VALUES ($1, 'pip/test.webm', $2)`, sessionID, status)
}

// campaignSessionFixture wires organization -> campaign -> candidate -> invite
// and a session bound to both the campaign and the invite.
type campaignSessionFixture struct {
	UserID     string
	CampaignID string
	InviteID   string
	SessionID  string
}

func seedCampaignSession(t *testing.T, db *sql.DB, snapshotJSON *string) campaignSessionFixture {
	t.Helper()
	userID := seedUser(t, db)
	jdID := seedJobDescription(t, db, userID, "jd text", nil)
	orgID := seedOrganization(t, db)
	campaignID := seedCampaign(t, db, orgID, userID)
	candidateID := seedCandidate(t, db, orgID)
	inviteID := seedInvite(t, db, campaignID, candidateID, snapshotJSON)
	sessionID := seedSession(t, db, userID, jdID, sessionSeed{
		Status: "interviewing", CampaignID: &campaignID, InviteID: &inviteID,
	})
	return campaignSessionFixture{UserID: userID, CampaignID: campaignID, InviteID: inviteID, SessionID: sessionID}
}

// TestPGGuardRejectsNonTestDatabase pins the gate itself (no DB needed): a
// URL naming a database without the _test suffix is refused before any SQL.
func TestPGGuardRejectsNonTestDatabase(t *testing.T) {
	cases := map[string]bool{
		"postgres://test:test@127.0.0.1:55432/interview_test?sslmode=disable": true,
		"postgres://test:test@pg-test:5432/interview_test":                    true,
		"postgres://test:test@127.0.0.1:55432/interview_platform":             false,
		"postgres://test:test@127.0.0.1:55432/":                               false,
		"postgres://test:test@127.0.0.1:55432/interview_test_":                false,
		"://not a url": false,
	}
	for raw, ok := range cases {
		_, err := testDatabaseName(raw)
		if ok && err != nil {
			t.Errorf("%s: unexpected error %v", raw, err)
		}
		if !ok && err == nil {
			t.Errorf("%s: expected refusal", raw)
		}
	}
}
