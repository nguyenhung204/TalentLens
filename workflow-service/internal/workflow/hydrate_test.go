package workflow

import (
	"testing"
	"time"
)

func TestPrescribedBankIndex(t *testing.T) {
	t.Parallel()

	cases := []struct {
		name          string
		questionIndex int
		wantIndex     int
		wantOK        bool
	}{
		{name: "greeting_reserved", questionIndex: 0, wantIndex: 0, wantOK: false},
		{name: "first_real_question", questionIndex: 1, wantIndex: 0, wantOK: true},
		{name: "second_real_question", questionIndex: 2, wantIndex: 1, wantOK: true},
		{name: "negative", questionIndex: -1, wantIndex: 0, wantOK: false},
	}

	for _, tc := range cases {
		tc := tc
		t.Run(tc.name, func(t *testing.T) {
			t.Parallel()
			got, ok := PrescribedBankIndex(tc.questionIndex)
			if ok != tc.wantOK {
				t.Fatalf("ok=%v, want %v", ok, tc.wantOK)
			}
			if got != tc.wantIndex {
				t.Fatalf("bankIndex=%d, want %d", got, tc.wantIndex)
			}
		})
	}
}

func TestTTLCache_ExpiryAndCapacity(t *testing.T) {
	now := time.Unix(0, 0)
	c := newTTLCache[int](2, time.Minute)
	c.now = func() time.Time { return now }

	c.put("a", 1)
	now = now.Add(time.Second)
	c.put("b", 2)
	if v, ok := c.get("a"); !ok || v != 1 {
		t.Fatalf("get a = %v,%v", v, ok)
	}

	now = now.Add(time.Second)
	c.put("c", 3) // over capacity: evicts the oldest insert ("a")
	if _, ok := c.get("a"); ok {
		t.Fatal("oldest entry should have been evicted")
	}
	if v, ok := c.get("c"); !ok || v != 3 {
		t.Fatalf("get c = %v,%v", v, ok)
	}

	now = now.Add(2 * time.Minute)
	if _, ok := c.get("b"); ok {
		t.Fatal("expired entry must not be returned")
	}
}

func TestHydratedContextCloneDoesNotShareSlices(t *testing.T) {
	orig := &HydratedContext{Competencies: []string{"go"}}
	cp := orig.clone()
	cp.Competencies[0] = "rust"
	if orig.Competencies[0] != "go" {
		t.Fatal("clone must not alias the cached competencies slice")
	}
}
