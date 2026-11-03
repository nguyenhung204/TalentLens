package repository

import (
	"errors"
	"testing"
	"time"

	"github.com/lib/pq"
)

func TestIsPermanentError(t *testing.T) {
	cases := []struct {
		name string
		err  error
		want bool
	}{
		{"data exception", &pq.Error{Code: "22P02"}, true},
		{"integrity violation", &pq.Error{Code: "23505"}, true},
		{"wrapped integrity", errors.Join(errors.New("ctx"), &pq.Error{Code: "23503"}), true},
		{"connection failure", &pq.Error{Code: "08006"}, false},
		{"plain error", errors.New("boom"), false},
		{"nil", nil, false},
	}
	for _, tc := range cases {
		if got := IsPermanentError(tc.err); got != tc.want {
			t.Errorf("%s: IsPermanentError = %v, want %v", tc.name, got, tc.want)
		}
	}
}

// A failed connect is cached for RetryInterval: the second call must return
// the same error without dialling again.
func TestConnectCachesFailureWithinRetryInterval(t *testing.T) {
	t.Setenv("DATABASE_URL", "postgres://u:p@127.0.0.1:1/db?sslmode=disable&connect_timeout=1")
	old := RetryInterval
	RetryInterval = time.Hour
	t.Cleanup(func() { RetryInterval = old })

	p := NewPostgres()
	err1 := p.Connect()
	if err1 == nil {
		t.Fatal("expected connect error against closed port")
	}
	start := time.Now()
	err2 := p.Connect()
	if err2 == nil || err2.Error() != err1.Error() {
		t.Fatalf("second Connect = %v, want cached %v", err2, err1)
	}
	if time.Since(start) > 200*time.Millisecond {
		t.Fatalf("second Connect re-dialled (%v)", time.Since(start))
	}
}
