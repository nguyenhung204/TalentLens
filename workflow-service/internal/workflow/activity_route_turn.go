package workflow

import (
	"context"
	"fmt"
	"hash/fnv"
	"strings"
	"time"

	pb "github.com/ai-interview/generated"
	"github.com/ai-interview/workflow-service/internal/tracing"
	"go.opentelemetry.io/otel/attribute"
	"go.opentelemetry.io/otel/codes"
	"go.temporal.io/sdk/activity"
	"go.temporal.io/sdk/temporal"
)

// RouteNextTurn calls the AI Service to decide encourage | clarify | redirect | confirm | follow_up | next.
// Pure I/O: does not mutate workflow state or counters.
func (a *InterviewActivities) RouteNextTurn(ctx context.Context, input RouteNextTurnInput) (*RouteNextTurnResult, error) {
	ctx, span := tracing.StartActivitySpan(ctx, "workflow.activity.route_next_turn", input.SessionID)
	defer span.End()

	span.SetAttributes(
		attribute.String("activity.language_preference", input.LanguagePreference),
		attribute.Int("activity.encourage_count", input.EncourageCount),
		attribute.Int("activity.clarify_count", input.ClarifyCount),
	)

	jdText := input.JobDescriptionText
	cvSummary := input.CvSummary
	if jdText == "" || cvSummary == "" {
		hydrated, herr := hydrateSessionContextWith(ctx, a.db(), input.JDID, input.CVID, input.SessionID, 0)
		if herr == nil && hydrated != nil {
			if jdText == "" {
				jdText = hydrated.JobDescriptionText
			}
			if cvSummary == "" && hydrated.CvDataJSON != "" {
				// Keep full JSON for keyword extract; PrepareRouteContext shortens.
				cvSummary = hydrated.CvDataJSON
			}
		}
	}

	historyInput := input.ConversationHistory
	historyInput, jdText, cvSummary = prepareRouteContextCached(input.SessionID, historyInput, jdText, cvSummary)

	history := make([]*pb.ConversationTurn, 0, len(historyInput))
	for _, entry := range historyInput {
		role := entry.Role
		if role == "interviewer" {
			role = "assistant"
		}
		history = append(history, &pb.ConversationTurn{
			Role:       role,
			Text:       entry.Text,
			Source:     entry.Source,
			Confidence: entry.Confidence,
		})
	}

	prev := make([]*pb.PreviousTopic, 0, len(input.PreviousTopics))
	for _, topic := range input.PreviousTopics {
		prev = append(prev, &pb.PreviousTopic{
			QuestionIndex:    int32(topic.QuestionIndex),
			QuestionText:     topic.QuestionText,
			ExpectedConcepts: append([]string(nil), topic.ExpectedConcepts...),
			AnswerSoFar:      topic.AnswerSoFar,
		})
	}

	req := &pb.RouteNextTurnRequest{
		SessionId:                input.SessionID,
		LanguagePreference:       input.LanguagePreference,
		CurrentQuestionText:      input.CurrentQuestionText,
		AnswerText:               input.AnswerText,
		ConversationalContext:    input.ConversationalContext,
		ContextSource:            input.ContextSource,
		ContextConfidence:        input.ContextConfidence,
		ConversationHistory:      history,
		JobDescriptionText:       jdText,
		CvSummary:                cvSummary,
		EncourageCount:           int32(input.EncourageCount),
		ClarifyCount:             int32(input.ClarifyCount),
		ConsecutiveRedirectCount: int32(input.ConsecutiveRedirects),
		ExpectedConcepts:         append([]string(nil), input.ExpectedConcepts...),
		PreviousTopics:           prev,
		FollowUpDepth:            int32(input.FollowUpDepth),
		MaxFollowUpDepth:         int32(input.MaxFollowUpDepth),
		ExploredTopics:           append([]string(nil), input.ExploredTopics...),
		ConceptsCovered:          append([]string(nil), input.ConceptsCovered...),
		PendingConfirmTopic:      input.PendingConfirmTopic,
	}

	// Soft short-circuit: second consecutive off-topic → boundary + next
	// without spending an LLM call (workflow also caps redirect→next).
	if input.ConsecutiveRedirects >= 1 {
		activity.GetLogger(ctx).Info(
			"[slo] consecutive_redirect_cap",
			"sessionId", input.SessionID,
			"consecutiveRedirects", input.ConsecutiveRedirects,
		)
		return &RouteNextTurnResult{
			Action:     "next",
			SpokenText: redirectBarrierSpoken(input.LanguagePreference),
			Reason:     "consecutive_redirect_cap",
		}, nil
	}

	// Tiered silence escalation (no LLM call): first silence defers to the LLM
	// for a natural nudge; the second silence emits a softer "want me to repeat?"
	// nudge; further silence auto-advances so the interview never deadlocks.
	if strings.TrimSpace(input.AnswerText) == "" && strings.TrimSpace(input.ConversationalContext) == "" {
		if act, spoken := resolveSilenceEscalation(
			input.EncourageCount, input.LanguagePreference,
		); act != "" {
			activity.GetLogger(ctx).Info(
				"[slo] silence_escalation",
				"sessionId", input.SessionID,
				"encourageCount", input.EncourageCount,
				"action", act,
			)
			return &RouteNextTurnResult{
				Action:     act,
				SpokenText: spoken,
				Reason:     "silence_tier",
			}, nil
		}
	}

	resp, err := callAIService(ctx, span, "RouteNextTurn", liveCallDeadline, func(callCtx context.Context) (*pb.RouteNextTurnResponse, error) {
		return a.aiClient.RouteNextTurn(callCtx, req)
	})
	if err != nil {
		span.RecordError(err)
		span.SetStatus(codes.Error, "RouteNextTurn failed")
		return nil, err
	}

	action := strings.ToLower(strings.TrimSpace(resp.GetAction()))
	spoken := strings.TrimSpace(resp.GetSpokenText())
	if !isLiveRouteAction(action) {
		// Protocol violation (unknown FSM action): retrying the same request
		// cannot fix a contract mismatch, so fail fast instead of burning the
		// live turn's retry budget.
		return nil, temporal.NewNonRetryableApplicationError(
			fmt.Sprintf("RouteNextTurn returned invalid action %q", resp.GetAction()),
			"InvalidRouteAction", nil)
	}
	if spoken == "" {
		if action == "confirm" {
			topic := ""
			if resp.GetFollowUp() != nil {
				topic = resp.GetFollowUp().GetTopic()
			}
			spoken = confirmFallbackSpoken(input.LanguagePreference, topic)
		} else {
			return nil, fmt.Errorf("RouteNextTurn returned empty spoken text for action %q", action)
		}
	}

	hits := make([]OverlapHit, 0, len(resp.GetOverlapHits()))
	for _, hit := range resp.GetOverlapHits() {
		idx := int(hit.GetQuestionIndex())
		excerpt := strings.TrimSpace(hit.GetExcerpt())
		if idx <= 0 {
			continue
		}
		hits = append(hits, OverlapHit{
			QuestionIndex: idx,
			Excerpt:       excerpt,
			Confidence:    hit.GetConfidence(),
			Evidence:      strings.TrimSpace(hit.GetEvidence()),
			IsExplicit:    hit.GetIsExplicit(),
		})
	}

	var candidate TopicCandidate
	if fu := resp.GetFollowUp(); fu != nil {
		candidate = TopicCandidate{
			Topic:      strings.TrimSpace(fu.GetTopic()),
			Confidence: fu.GetConfidence(),
			Evidence:   strings.TrimSpace(fu.GetEvidence()),
			IsExplicit: fu.GetIsExplicit(),
			Source:     strings.TrimSpace(fu.GetSource()),
			Value:      strings.TrimSpace(fu.GetValue()),
		}
	}

	span.SetAttributes(attribute.String("route.action", action))
	span.SetStatus(codes.Ok, "")
	return &RouteNextTurnResult{
		Action:               action,
		SpokenText:           spoken,
		Reason:               resp.GetReason(),
		OverlapHits:          hits,
		FollowUp:             candidate,
		ConceptsCoveredDelta: append([]string(nil), resp.GetConceptsCoveredDelta()...),
		Relevance:            resp.GetRelevance(),
		MissingConcepts:      append([]string(nil), resp.GetMissingConcepts()...),
	}, nil
}

// routeContextCache memoises the keyword-ized JD / CV strings PrepareRouteContext
// derives for RouteNextTurn, keyed by session and a hash of the raw inputs, so
// the regex extraction runs once per session instead of on every turn.
var routeContextCache = newTTLCache[[2]string](
	envInt("HYDRATE_CACHE_SIZE", 2048),
	envDuration("HYDRATE_CACHE_TTL", 10*time.Minute),
)

func prepareRouteContextCached(sessionID string, history []ConversationEntry, jdText, cvSummary string) ([]ConversationEntry, string, string) {
	h := fnv.New64a()
	_, _ = h.Write([]byte(jdText))
	_, _ = h.Write([]byte{0})
	_, _ = h.Write([]byte(cvSummary))
	key := fmt.Sprintf("%s|%x|%d|%d", sessionID, h.Sum64(), len(jdText), len(cvSummary))
	if cached, ok := routeContextCache.get(key); ok {
		return history, cached[0], cached[1]
	}
	outHistory, jdOut, cvOut := PrepareRouteContext(sessionID, history, jdText, cvSummary)
	routeContextCache.put(key, [2]string{jdOut, cvOut})
	return outHistory, jdOut, cvOut
}

func isLiveRouteAction(action string) bool {
	switch action {
	case "encourage", "clarify", "redirect", "wait", "confirm", "follow_up", "next", "meta":
		return true
	default:
		return false
	}
}
