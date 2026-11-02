package analytics

import (
	"context"
	"database/sql"
	"database/sql/driver"
	"errors"
	"io"
	"testing"
	"time"

	"github.com/ai-interview/workflow-service/internal/repository"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

// fakeDriver is a minimal database/sql driver; the DSN selects its behaviour.
type fakeDriver struct{}

type fakeConn struct{ mode string }

const (
	modeOK    = "ok"
	modeError = "error"
	modeHang  = "hang"
	modeEmpty = "empty"
)

var errFakeDB = errors.New("connection refused")

func (fakeDriver) Open(dsn string) (driver.Conn, error) { return &fakeConn{mode: dsn}, nil }

func (c *fakeConn) Prepare(string) (driver.Stmt, error) { return nil, errors.New("not supported") }
func (c *fakeConn) Close() error                        { return nil }
func (c *fakeConn) Begin() (driver.Tx, error)           { return nil, errors.New("not supported") }

func (c *fakeConn) QueryContext(ctx context.Context, _ string, _ []driver.NamedValue) (driver.Rows, error) {
	switch c.mode {
	case modeError:
		return nil, errFakeDB
	case modeHang:
		<-ctx.Done()
		return nil, ctx.Err()
	case modeEmpty:
		return &fakeRows{values: []driver.Value{int64(2), int64(0), nil, nil}}, nil
	default:
		return &fakeRows{values: []driver.Value{int64(4), int64(3), 1200.5, 7.25}}, nil
	}
}

type fakeRows struct {
	values []driver.Value
	done   bool
}

func (r *fakeRows) Columns() []string { return []string{"total", "completed", "duration", "score"} }
func (r *fakeRows) Close() error      { return nil }
func (r *fakeRows) Next(dest []driver.Value) error {
	if r.done {
		return io.EOF
	}
	copy(dest, r.values)
	r.done = true
	return nil
}

func init() { sql.Register("analytics-fake", fakeDriver{}) }

func openFake(t *testing.T, mode string) *repository.Analytics {
	t.Helper()
	db, err := sql.Open("analytics-fake", mode)
	require.NoError(t, err)
	t.Cleanup(func() { _ = db.Close() })
	return repository.NewAnalytics(db)
}

func TestQuery_ReturnsDatabaseAggregate(t *testing.T) {
	start := time.Date(2026, 10, 1, 0, 0, 0, 0, time.UTC)
	end := start.Add(24 * time.Hour)

	result, err := NewAggregator(openFake(t, modeOK)).Query(context.Background(), start, end, "daily")

	require.NoError(t, err)
	assert.Equal(t, int64(4), result.TotalSessions)
	assert.Equal(t, int64(3), result.CompletedSessions)
	require.NotNil(t, result.AverageDuration)
	require.NotNil(t, result.AverageScore)
	assert.Equal(t, 1200.5, *result.AverageDuration)
	assert.Equal(t, 7.25, *result.AverageScore)
	assert.Equal(t, start, result.PeriodStart)
	assert.Equal(t, end, result.PeriodEnd)
}

// No completed session in range: averages are "no data" (nil), not 0.
func TestQuery_EmptyPeriodHasNilAverages(t *testing.T) {
	result, err := NewAggregator(openFake(t, modeEmpty)).Query(context.Background(), time.Time{}, time.Now(), "daily")

	require.NoError(t, err)
	assert.Equal(t, int64(2), result.TotalSessions)
	assert.Equal(t, int64(0), result.CompletedSessions)
	assert.Nil(t, result.AverageDuration)
	assert.Nil(t, result.AverageScore)
}

// A DB outage must surface as an error, not as an all-zero report.
func TestQuery_DatabaseErrorIsReturned(t *testing.T) {
	result, err := NewAggregator(openFake(t, modeError)).Query(context.Background(), time.Time{}, time.Now(), "daily")

	assert.Nil(t, result)
	assert.ErrorIs(t, err, errFakeDB)
}

func TestQuery_NoDatabaseIsUnavailable(t *testing.T) {
	result, err := NewAggregator(nil).Query(context.Background(), time.Time{}, time.Now(), "daily")

	assert.Nil(t, result)
	assert.ErrorIs(t, err, ErrUnavailable)
}

// The request context bounds the query: a cancelled RPC stops waiting.
func TestQuery_UsesRequestContext(t *testing.T) {
	ctx, cancel := context.WithTimeout(context.Background(), 50*time.Millisecond)
	defer cancel()

	startedAt := time.Now()
	_, err := NewAggregator(openFake(t, modeHang)).Query(ctx, time.Time{}, time.Now(), "daily")

	assert.ErrorIs(t, err, context.DeadlineExceeded)
	assert.Less(t, time.Since(startedAt), queryTimeout, "query must not outlive the request deadline")
}
