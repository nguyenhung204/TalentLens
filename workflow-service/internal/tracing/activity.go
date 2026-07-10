package tracing

import (
	"context"

	"go.opentelemetry.io/otel/attribute"
	"go.opentelemetry.io/otel/trace"
)

// ActivitySpanKind is used to categorize Temporal activity spans.
const (
	ActivityQuestionGeneration = "workflow.activity.question_generation"
	ActivityEvaluation         = "workflow.activity.evaluation"
	ActivitySummary            = "workflow.activity.summary"
)

// StartActivitySpan creates a child span for a Temporal workflow activity with the
// sessionId attribute and additional optional attributes. Use this to trace individual
// activity executions like question generation, evaluation, and summary.
func StartActivitySpan(ctx context.Context, activityName string, sessionID string, attrs ...attribute.KeyValue) (context.Context, trace.Span) {
	allAttrs := []attribute.KeyValue{
		attribute.String("sessionId", sessionID),
		attribute.String("temporal.activity", activityName),
	}
	allAttrs = append(allAttrs, attrs...)

	ctx, span := Tracer().Start(ctx, activityName,
		trace.WithSpanKind(trace.SpanKindInternal),
		trace.WithAttributes(allAttrs...),
	)
	return ctx, span
}

// StartQuestionGenerationSpan creates a child span for the question generation activity.
func StartQuestionGenerationSpan(ctx context.Context, sessionID string, questionIndex int) (context.Context, trace.Span) {
	return StartActivitySpan(ctx, ActivityQuestionGeneration, sessionID,
		attribute.Int("question.index", questionIndex),
	)
}

// StartEvaluationSpan creates a child span for the answer evaluation activity.
func StartEvaluationSpan(ctx context.Context, sessionID string, questionIndex int) (context.Context, trace.Span) {
	return StartActivitySpan(ctx, ActivityEvaluation, sessionID,
		attribute.Int("question.index", questionIndex),
	)
}

// StartSummarySpan creates a child span for the session summary generation activity.
func StartSummarySpan(ctx context.Context, sessionID string) (context.Context, trace.Span) {
	return StartActivitySpan(ctx, ActivitySummary, sessionID)
}
