package workflow

import (
	"os"
	"testing"
	"time"
)

// TestMain keeps a failed Postgres dial cached for the whole run: unit tests
// have no database, and re-dialing the default "postgres" host every
// hydrateDBRetryInterval would add a multi-second DNS timeout per test.
func TestMain(m *testing.M) {
	hydrateDBRetryInterval = time.Hour
	os.Exit(m.Run())
}
