package workflow

import (
	"strings"
	"testing"
)

func TestAppendExpectedAnswerRubric_PrefersCampaignOverride(t *testing.T) {
	t.Parallel()

	jd := "Backend engineer JD"
	campaign := "Must mention Kafka partitions and consumer groups"
	got := AppendExpectedAnswerRubric(jd, campaign)
	for _, part := range []string{jd, expectedAnswerRubricMarker, campaign} {
		if !strings.Contains(got, part) {
			t.Fatalf("missing %q in:\n%s", part, got)
		}
	}
}

func TestAppendExpectedAnswerRubric_EmptyIgnored(t *testing.T) {
	t.Parallel()
	jd := "JD only"
	if got := AppendExpectedAnswerRubric(jd, "  "); got != jd {
		t.Fatalf("got %q, want %q", got, jd)
	}
}

func TestAppendExpectedAnswerRubric_Idempotent(t *testing.T) {
	t.Parallel()
	once := AppendExpectedAnswerRubric("JD", "Rubric A")
	twice := AppendExpectedAnswerRubric(once, "Rubric B")
	if twice != once {
		t.Fatalf("should not append twice:\n%s", twice)
	}
}
