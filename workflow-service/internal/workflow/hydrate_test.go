package workflow

import "testing"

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
