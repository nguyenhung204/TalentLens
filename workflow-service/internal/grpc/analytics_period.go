package grpc

import (
	"fmt"
	"strings"
	"time"
)

// dateOnlyLayout is the ISO-8601 calendar date the Gateway DTO (IsISO8601)
// also accepts besides a full RFC 3339 timestamp.
const dateOnlyLayout = "2006-01-02"

// parseAnalyticsPeriod validates the GetAnalytics range. Both bounds are
// required: silently widening a malformed bound to "all time" / "now" used to
// return a plausible but wrong aggregate. A date-only end covers that whole day.
func parseAnalyticsPeriod(rawStart, rawEnd string) (time.Time, time.Time, error) {
	start, _, err := parseAnalyticsBound("period_start", rawStart)
	if err != nil {
		return time.Time{}, time.Time{}, err
	}
	end, dateOnly, err := parseAnalyticsBound("period_end", rawEnd)
	if err != nil {
		return time.Time{}, time.Time{}, err
	}
	if dateOnly {
		end = end.Add(24*time.Hour - time.Nanosecond)
	}
	if end.Before(start) {
		return time.Time{}, time.Time{}, fmt.Errorf("period_end %q is before period_start %q", rawEnd, rawStart)
	}
	return start, end, nil
}

func parseAnalyticsBound(field, raw string) (time.Time, bool, error) {
	value := strings.TrimSpace(raw)
	if value == "" {
		return time.Time{}, false, fmt.Errorf("%s is required", field)
	}
	if t, err := time.Parse(time.RFC3339Nano, value); err == nil {
		return t, false, nil
	}
	if t, err := time.Parse(dateOnlyLayout, value); err == nil {
		return t, true, nil
	}
	return time.Time{}, false, fmt.Errorf("%s %q is not an RFC 3339 timestamp or YYYY-MM-DD date", field, raw)
}
