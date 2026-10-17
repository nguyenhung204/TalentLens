package dbconfig

import "testing"

func TestDSNPrefersDatabaseURL(t *testing.T) {
	t.Setenv("DATABASE_URL", "postgres://u:p@h:1/d")
	if got := DSN(); got != "postgres://u:p@h:1/d" {
		t.Fatalf("DSN() = %q", got)
	}
}

func TestDSNHasNoPasswordDefault(t *testing.T) {
	t.Setenv("DATABASE_URL", "")
	t.Setenv("DB_PASSWORD", "")
	t.Setenv("DB_HOST", "db")
	got := DSN()
	want := "postgres://interview:@db:5432/interview_platform?sslmode=disable"
	if got != want {
		t.Fatalf("DSN() = %q, want %q", got, want)
	}
}

func TestDSNEscapesPassword(t *testing.T) {
	t.Setenv("DATABASE_URL", "")
	t.Setenv("DB_PASSWORD", "p@ss/word")
	got := DSN()
	want := "postgres://interview:p%40ss%2Fword@postgres:5432/interview_platform?sslmode=disable"
	if got != want {
		t.Fatalf("DSN() = %q, want %q", got, want)
	}
	if d := Describe(); d != "postgres://interview:xxxxx@postgres:5432/interview_platform?sslmode=disable" {
		t.Fatalf("Describe() = %q", d)
	}
}
