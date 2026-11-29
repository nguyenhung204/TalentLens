package workflow

import (
	"context"

	"github.com/ai-interview/workflow-service/internal/repository"
)

// Store is the persistence port of the activities, hydration and audit log.
// Every SQL statement lives behind it (internal/repository.Postgres is the
// production implementation); activities never touch database/sql.
type Store interface {
	// Connect reports whether the backing database is usable (lazy pool).
	Connect() error

	JobDescription(ctx context.Context, jdID string) (text string, competencies []byte, found bool, err error)
	CVStructuredData(ctx context.Context, cvID string) (raw []byte, found bool, err error)
	CVStructuredDataFallback(ctx context.Context, cvID string) []byte
	QuestionsSnapshot(ctx context.Context, sessionID string) ([]byte, error)
	CountCampaignQuestions(ctx context.Context, sessionID string) (int, error)
	CampaignQuestionAt(ctx context.Context, sessionID string, offset int) (repository.CampaignQuestion, bool, error)
	GreetingContext(ctx context.Context, sessionID string) (companyName, positionTitle string, found bool, err error)

	OfflineReadiness(ctx context.Context, sessionID string) (repository.OfflineReadiness, error)
	ListAnswers(ctx context.Context, sessionID string) ([]repository.AnswerRow, error)
	AppendCrossAnswer(ctx context.Context, sessionID string, questionIndex int, excerpt string) error
	UpsertExpectedConcepts(ctx context.Context, sessionID string, questionIndex int, questionText, conceptsJSON string) error
	LoadEvaluationRows(ctx context.Context, sessionID string) ([]repository.EvaluationQARow, error)
	UpsertEvaluationInput(ctx context.Context, sessionID string, questionIndex int, questionText, payloadJSON string) error

	InsertAuditLog(ctx context.Context, row repository.AuditLogRow) error
}

var _ Store = (*repository.Postgres)(nil)

// defaultStore backs the package-level HydrateSessionContext /
// CountPrescribedQuestions and every activity struct built by the
// constructors. Its pool is lazy, so creating it performs no I/O.
//
// It is process-wide and NOT guarded by a lock: it is written once at
// startup (cmd/server) before any worker runs and only read afterwards.
// Tests that swap it must NOT use t.Parallel (and should restore it in
// t.Cleanup), otherwise two tests race on this variable.
var defaultStore Store = repository.NewPostgres()

// SetDefaultStore replaces the process-wide store. Call it once at startup,
// before building activities or serving RPCs (cmd/server wiring, tests).
//
// Not safe for concurrent use (no lock, see defaultStore): never call it from
// a test that uses t.Parallel. Swapping the store also drops the hydrate
// cache, so HydrateSessionContext never serves rows memoised from the
// previous store.
func SetDefaultStore(s Store) {
	if s != nil {
		defaultStore = s
		hydrateCache.reset()
	}
}

// withStore overrides the store of these activities (tests, custom wiring).
func (a *InterviewActivities) withStore(s Store) *InterviewActivities {
	a.store = s
	return a
}

// withStore overrides the store of these activities (tests, custom wiring).
func (a *BackgroundActivities) withStore(s Store) *BackgroundActivities {
	a.store = s
	return a
}

func (a *InterviewActivities) db() Store {
	if a != nil && a.store != nil {
		return a.store
	}
	return defaultStore
}

func (a *BackgroundActivities) db() Store {
	if a != nil && a.store != nil {
		return a.store
	}
	return defaultStore
}
