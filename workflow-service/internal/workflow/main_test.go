package workflow

import (
	"github.com/ai-interview/workflow-service/internal/repository"
	"os"
	"testing"
	"time"
)

// TestMain keeps a failed Postgres dial cached for the whole run: unit tests
// have no database, and re-dialing the default "postgres" host every
// repository.RetryInterval would add a multi-second DNS timeout per test.
func TestMain(m *testing.M) {
	repository.RetryInterval = time.Hour
	os.Exit(m.Run())
}
