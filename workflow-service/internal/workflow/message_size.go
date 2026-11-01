package workflow

import "strings"

// isMessageSizeLimitError recognises grpc-go / grpcio ResourceExhausted
// messages caused by an oversized message or metadata rather than load.
func isMessageSizeLimitError(msg string) bool {
	m := strings.ToLower(msg)
	return strings.Contains(m, "larger than max") ||
		strings.Contains(m, "message too large") ||
		strings.Contains(m, "header list size") ||
		strings.Contains(m, "metadata size") ||
		strings.Contains(m, "exceeds limit") ||
		strings.Contains(m, "exceeds the limit")
}
