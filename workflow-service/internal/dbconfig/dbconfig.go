// Package dbconfig is the single source of the Postgres connection string
// for every workflow-service component.
package dbconfig

import (
	"fmt"
	"net/url"
	"os"
)

// DSN returns DATABASE_URL when set, otherwise a URL built from DB_* variables.
// Non-secret parts default to the compose values; the password never has a
// default, so a missing DB_PASSWORD fails authentication instead of silently
// using a well-known credential.
func DSN() string {
	if dsn := os.Getenv("DATABASE_URL"); dsn != "" {
		return dsn
	}
	u := url.URL{
		Scheme:   "postgres",
		User:     url.UserPassword(envOr("DB_USER", "interview"), os.Getenv("DB_PASSWORD")),
		Host:     envOr("DB_HOST", "postgres") + ":" + envOr("DB_PORT", "5432"),
		Path:     "/" + envOr("DB_NAME", "interview_platform"),
		RawQuery: "sslmode=disable",
	}
	return u.String()
}

// Configured reports whether Postgres was explicitly configured. Callers whose
// DB write is optional (audit log) stay log-only in local runs without it.
func Configured() bool {
	return os.Getenv("DATABASE_URL") != "" || os.Getenv("DB_HOST") != ""
}

// Describe returns the DSN with the password redacted, for logs.
func Describe() string {
	u, err := url.Parse(DSN())
	if err != nil {
		return "<invalid DSN>"
	}
	return fmt.Sprint(u.Redacted())
}

func envOr(key, fallback string) string {
	if v := os.Getenv(key); v != "" {
		return v
	}
	return fallback
}
