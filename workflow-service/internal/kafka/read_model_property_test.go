package kafka

import (
	"testing"
	"time"

	"pgregory.net/rapid"
)

// **Validates: Requirements 9.6**
// Property 13: Read Model Projection from Events
// For any valid domain event consumed by the Workflow Service, applying the event to the
// current read model state SHALL produce a new state that correctly reflects the event's data.
// Applying the same event twice (idempotent processing) SHALL produce the same final state
// as applying it once.

// --- Custom rapid generators ---

// genUserID generates a random user ID string.
func genUserID() *rapid.Generator[string] {
	return rapid.Custom[string](func(t *rapid.T) string {
		return rapid.StringMatching(`user-[a-z0-9]{4,12}`).Draw(t, "userID")
	})
}

// genFileID generates a random file ID string.
func genFileID() *rapid.Generator[string] {
	return rapid.Custom[string](func(t *rapid.T) string {
		return rapid.StringMatching(`file-[a-z0-9]{4,12}`).Draw(t, "fileID")
	})
}

// genJDID generates a random job description ID string.
func genJDID() *rapid.Generator[string] {
	return rapid.Custom[string](func(t *rapid.T) string {
		return rapid.StringMatching(`jd-[a-z0-9]{4,12}`).Draw(t, "jdID")
	})
}

// genTimestamp generates a random timestamp within the last year.
func genTimestamp() *rapid.Generator[time.Time] {
	return rapid.Custom[time.Time](func(t *rapid.T) time.Time {
		offsetSeconds := rapid.IntRange(0, 365*24*3600).Draw(t, "offsetSeconds")
		return time.Now().Add(-time.Duration(offsetSeconds) * time.Second).Truncate(time.Millisecond)
	})
}

// genFieldsMap generates a random map of string fields for user profile events.
func genFieldsMap() *rapid.Generator[map[string]string] {
	return rapid.Custom[map[string]string](func(t *rapid.T) map[string]string {
		fieldKeys := []string{"name", "email", "phone", "bio", "title", "company", "location"}
		numFields := rapid.IntRange(1, len(fieldKeys)).Draw(t, "numFields")

		fields := make(map[string]string, numFields)
		for i := 0; i < numFields; i++ {
			keyIdx := rapid.IntRange(0, len(fieldKeys)-1).Draw(t, "keyIdx")
			value := rapid.StringMatching(`[A-Za-z0-9@. ]{1,50}`).Draw(t, "fieldValue")
			fields[fieldKeys[keyIdx]] = value
		}
		return fields
	})
}

// genStructuredData generates a random structured data map for CV processed events.
func genStructuredData() *rapid.Generator[map[string]interface{}] {
	return rapid.Custom[map[string]interface{}](func(t *rapid.T) map[string]interface{} {
		data := make(map[string]interface{})

		numSkills := rapid.IntRange(1, 5).Draw(t, "numSkills")
		skills := make([]interface{}, numSkills)
		for i := 0; i < numSkills; i++ {
			skills[i] = rapid.StringMatching(`[A-Za-z]{3,15}`).Draw(t, "skill")
		}
		data["skills"] = skills

		numExp := rapid.IntRange(0, 3).Draw(t, "numExperience")
		if numExp > 0 {
			experience := make([]interface{}, numExp)
			for i := 0; i < numExp; i++ {
				experience[i] = rapid.StringMatching(`[A-Za-z ]{5,30}`).Draw(t, "experience")
			}
			data["experience"] = experience
		}

		return data
	})
}

// genStringSlice generates a random slice of strings (for competencies/skills).
func genStringSlice() *rapid.Generator[[]string] {
	return rapid.Custom[[]string](func(t *rapid.T) []string {
		numItems := rapid.IntRange(1, 8).Draw(t, "numItems")
		items := make([]string, numItems)
		for i := 0; i < numItems; i++ {
			items[i] = rapid.StringMatching(`[a-z]{3,20}`).Draw(t, "item")
		}
		return items
	})
}

// --- User Profile Event ---
type userProfileEvent struct {
	UserID    string
	Fields    map[string]string
	Timestamp time.Time
}

func genUserProfileEvent() *rapid.Generator[userProfileEvent] {
	return rapid.Custom[userProfileEvent](func(t *rapid.T) userProfileEvent {
		return userProfileEvent{
			UserID:    genUserID().Draw(t, "userID"),
			Fields:    genFieldsMap().Draw(t, "fields"),
			Timestamp: genTimestamp().Draw(t, "timestamp"),
		}
	})
}

// --- CV Processed Event ---
type cvProcessedEvent struct {
	UserID         string
	FileID         string
	StructuredData map[string]interface{}
}

func genCVProcessedEvent() *rapid.Generator[cvProcessedEvent] {
	return rapid.Custom[cvProcessedEvent](func(t *rapid.T) cvProcessedEvent {
		return cvProcessedEvent{
			UserID:         genUserID().Draw(t, "userID"),
			FileID:         genFileID().Draw(t, "fileID"),
			StructuredData: genStructuredData().Draw(t, "structuredData"),
		}
	})
}

// --- JD Analyzed Event ---
type jdAnalyzedEvent struct {
	JDID         string
	Competencies []string
	Skills       []string
}

func genJDAnalyzedEvent() *rapid.Generator[jdAnalyzedEvent] {
	return rapid.Custom[jdAnalyzedEvent](func(t *rapid.T) jdAnalyzedEvent {
		return jdAnalyzedEvent{
			JDID:         genJDID().Draw(t, "jdID"),
			Competencies: genStringSlice().Draw(t, "competencies"),
			Skills:       genStringSlice().Draw(t, "skills"),
		}
	})
}

// --- Property Tests ---

// TestProperty_UserProfile_Idempotency verifies that applying the same user profile
// event twice produces the same state as applying it once.
func TestProperty_UserProfile_Idempotency(t *testing.T) {
	rapid.Check(t, func(t *rapid.T) {
		evt := genUserProfileEvent().Draw(t, "event")
		rm := NewReadModel()

		// Apply once
		rm.ApplyUserProfileChanged(evt.UserID, evt.Fields, evt.Timestamp)
		profileAfterFirst, ok1 := rm.GetUserProfile(evt.UserID)

		// Apply same event again
		rm.ApplyUserProfileChanged(evt.UserID, evt.Fields, evt.Timestamp)
		profileAfterSecond, ok2 := rm.GetUserProfile(evt.UserID)

		// Both lookups should succeed
		if !ok1 || !ok2 {
			t.Fatalf("expected profile to exist after apply, got ok1=%v ok2=%v", ok1, ok2)
		}

		// State after double-apply must equal state after single apply
		if profileAfterFirst.UserID != profileAfterSecond.UserID {
			t.Fatalf("UserID mismatch: %v != %v", profileAfterFirst.UserID, profileAfterSecond.UserID)
		}
		if profileAfterFirst.UpdatedAt != profileAfterSecond.UpdatedAt {
			t.Fatalf("UpdatedAt mismatch: %v != %v", profileAfterFirst.UpdatedAt, profileAfterSecond.UpdatedAt)
		}
		if len(profileAfterFirst.Fields) != len(profileAfterSecond.Fields) {
			t.Fatalf("Fields length mismatch: %d != %d", len(profileAfterFirst.Fields), len(profileAfterSecond.Fields))
		}
		for k, v := range profileAfterFirst.Fields {
			if profileAfterSecond.Fields[k] != v {
				t.Fatalf("Fields[%q] mismatch: %v != %v", k, v, profileAfterSecond.Fields[k])
			}
		}
	})
}

// TestProperty_CVProcessed_Idempotency verifies that applying the same CV processed
// event twice produces the same state as applying it once (duplicate fileID is skipped).
func TestProperty_CVProcessed_Idempotency(t *testing.T) {
	rapid.Check(t, func(t *rapid.T) {
		evt := genCVProcessedEvent().Draw(t, "event")
		rm := NewReadModel()

		// Apply once
		rm.ApplyCVProcessed(evt.UserID, evt.FileID, evt.StructuredData)
		cvsAfterFirst := rm.GetProcessedCVs(evt.UserID)

		// Apply same event again
		rm.ApplyCVProcessed(evt.UserID, evt.FileID, evt.StructuredData)
		cvsAfterSecond := rm.GetProcessedCVs(evt.UserID)

		// Only one entry should exist (idempotent: fileID check)
		if len(cvsAfterFirst) != 1 {
			t.Fatalf("expected 1 CV after first apply, got %d", len(cvsAfterFirst))
		}
		if len(cvsAfterSecond) != 1 {
			t.Fatalf("expected 1 CV after second apply (idempotent), got %d", len(cvsAfterSecond))
		}

		// Data should match
		if cvsAfterSecond[0].FileID != evt.FileID {
			t.Fatalf("FileID mismatch: got %v want %v", cvsAfterSecond[0].FileID, evt.FileID)
		}
		if cvsAfterSecond[0].UserID != evt.UserID {
			t.Fatalf("UserID mismatch: got %v want %v", cvsAfterSecond[0].UserID, evt.UserID)
		}
	})
}

// TestProperty_JDAnalyzed_Idempotency verifies that applying the same JD analyzed
// event twice produces the same state as applying it once (overwrite is idempotent).
func TestProperty_JDAnalyzed_Idempotency(t *testing.T) {
	rapid.Check(t, func(t *rapid.T) {
		evt := genJDAnalyzedEvent().Draw(t, "event")
		rm := NewReadModel()

		// Apply once
		rm.ApplyJDAnalyzed(evt.JDID, evt.Competencies, evt.Skills)
		jdAfterFirst, ok1 := rm.GetJDAnalysis(evt.JDID)

		// Apply same event again
		rm.ApplyJDAnalyzed(evt.JDID, evt.Competencies, evt.Skills)
		jdAfterSecond, ok2 := rm.GetJDAnalysis(evt.JDID)

		if !ok1 || !ok2 {
			t.Fatalf("expected JD analysis to exist, got ok1=%v ok2=%v", ok1, ok2)
		}

		// State after double-apply must equal state after single apply
		if jdAfterFirst.JDID != jdAfterSecond.JDID {
			t.Fatalf("JDID mismatch: %v != %v", jdAfterFirst.JDID, jdAfterSecond.JDID)
		}
		if len(jdAfterFirst.Competencies) != len(jdAfterSecond.Competencies) {
			t.Fatalf("Competencies length mismatch: %d != %d", len(jdAfterFirst.Competencies), len(jdAfterSecond.Competencies))
		}
		for i, c := range jdAfterFirst.Competencies {
			if jdAfterSecond.Competencies[i] != c {
				t.Fatalf("Competencies[%d] mismatch: %v != %v", i, c, jdAfterSecond.Competencies[i])
			}
		}
		if len(jdAfterFirst.Skills) != len(jdAfterSecond.Skills) {
			t.Fatalf("Skills length mismatch: %d != %d", len(jdAfterFirst.Skills), len(jdAfterSecond.Skills))
		}
		for i, s := range jdAfterFirst.Skills {
			if jdAfterSecond.Skills[i] != s {
				t.Fatalf("Skills[%d] mismatch: %v != %v", i, s, jdAfterSecond.Skills[i])
			}
		}
	})
}

// TestProperty_UserProfile_Correctness verifies that after applying a user profile event,
// querying the read model returns data matching the event.
func TestProperty_UserProfile_Correctness(t *testing.T) {
	rapid.Check(t, func(t *rapid.T) {
		evt := genUserProfileEvent().Draw(t, "event")
		rm := NewReadModel()

		rm.ApplyUserProfileChanged(evt.UserID, evt.Fields, evt.Timestamp)

		profile, ok := rm.GetUserProfile(evt.UserID)
		if !ok {
			t.Fatal("expected profile to exist after apply")
		}

		if profile.UserID != evt.UserID {
			t.Fatalf("UserID mismatch: got %v want %v", profile.UserID, evt.UserID)
		}
		if !profile.UpdatedAt.Equal(evt.Timestamp) {
			t.Fatalf("UpdatedAt mismatch: got %v want %v", profile.UpdatedAt, evt.Timestamp)
		}
		if len(profile.Fields) != len(evt.Fields) {
			t.Fatalf("Fields length mismatch: got %d want %d", len(profile.Fields), len(evt.Fields))
		}
		for k, v := range evt.Fields {
			if profile.Fields[k] != v {
				t.Fatalf("Fields[%q] mismatch: got %v want %v", k, profile.Fields[k], v)
			}
		}
	})
}

// TestProperty_CVProcessed_Correctness verifies that after applying a CV processed event,
// querying the read model returns data matching the event.
func TestProperty_CVProcessed_Correctness(t *testing.T) {
	rapid.Check(t, func(t *rapid.T) {
		evt := genCVProcessedEvent().Draw(t, "event")
		rm := NewReadModel()

		rm.ApplyCVProcessed(evt.UserID, evt.FileID, evt.StructuredData)

		cvs := rm.GetProcessedCVs(evt.UserID)
		if len(cvs) != 1 {
			t.Fatalf("expected 1 CV, got %d", len(cvs))
		}

		cv := cvs[0]
		if cv.UserID != evt.UserID {
			t.Fatalf("UserID mismatch: got %v want %v", cv.UserID, evt.UserID)
		}
		if cv.FileID != evt.FileID {
			t.Fatalf("FileID mismatch: got %v want %v", cv.FileID, evt.FileID)
		}

		// Verify structured data keys match
		for k := range evt.StructuredData {
			if _, exists := cv.StructuredData[k]; !exists {
				t.Fatalf("StructuredData key %q missing from projection", k)
			}
		}
	})
}

// TestProperty_JDAnalyzed_Correctness verifies that after applying a JD analyzed event,
// querying the read model returns data matching the event.
func TestProperty_JDAnalyzed_Correctness(t *testing.T) {
	rapid.Check(t, func(t *rapid.T) {
		evt := genJDAnalyzedEvent().Draw(t, "event")
		rm := NewReadModel()

		rm.ApplyJDAnalyzed(evt.JDID, evt.Competencies, evt.Skills)

		jd, ok := rm.GetJDAnalysis(evt.JDID)
		if !ok {
			t.Fatal("expected JD analysis to exist after apply")
		}

		if jd.JDID != evt.JDID {
			t.Fatalf("JDID mismatch: got %v want %v", jd.JDID, evt.JDID)
		}
		if len(jd.Competencies) != len(evt.Competencies) {
			t.Fatalf("Competencies length mismatch: got %d want %d", len(jd.Competencies), len(evt.Competencies))
		}
		for i, c := range evt.Competencies {
			if jd.Competencies[i] != c {
				t.Fatalf("Competencies[%d] mismatch: got %v want %v", i, jd.Competencies[i], c)
			}
		}
		if len(jd.Skills) != len(evt.Skills) {
			t.Fatalf("Skills length mismatch: got %d want %d", len(jd.Skills), len(evt.Skills))
		}
		for i, s := range evt.Skills {
			if jd.Skills[i] != s {
				t.Fatalf("Skills[%d] mismatch: got %v want %v", i, jd.Skills[i], s)
			}
		}
	})
}

// TestProperty_UserProfile_Independence verifies that applying a user profile event for
// one user doesn't affect other users' profiles.
func TestProperty_UserProfile_Independence(t *testing.T) {
	rapid.Check(t, func(t *rapid.T) {
		evt1 := genUserProfileEvent().Draw(t, "event1")
		evt2 := genUserProfileEvent().Draw(t, "event2")

		// Ensure different user IDs for meaningful independence test
		if evt1.UserID == evt2.UserID {
			evt2.UserID = evt1.UserID + "-other"
		}

		rm := NewReadModel()

		// Apply first event
		rm.ApplyUserProfileChanged(evt1.UserID, evt1.Fields, evt1.Timestamp)

		// Apply second event for different user
		rm.ApplyUserProfileChanged(evt2.UserID, evt2.Fields, evt2.Timestamp)

		// First user's data should be unchanged
		profile1, ok1 := rm.GetUserProfile(evt1.UserID)
		if !ok1 {
			t.Fatal("expected user1 profile to still exist")
		}
		if profile1.UserID != evt1.UserID {
			t.Fatalf("user1 UserID changed: got %v want %v", profile1.UserID, evt1.UserID)
		}
		if !profile1.UpdatedAt.Equal(evt1.Timestamp) {
			t.Fatalf("user1 UpdatedAt changed: got %v want %v", profile1.UpdatedAt, evt1.Timestamp)
		}
		for k, v := range evt1.Fields {
			if profile1.Fields[k] != v {
				t.Fatalf("user1 Fields[%q] changed: got %v want %v", k, profile1.Fields[k], v)
			}
		}

		// Second user's data should also be correct
		profile2, ok2 := rm.GetUserProfile(evt2.UserID)
		if !ok2 {
			t.Fatal("expected user2 profile to exist")
		}
		if profile2.UserID != evt2.UserID {
			t.Fatalf("user2 UserID mismatch: got %v want %v", profile2.UserID, evt2.UserID)
		}
	})
}

// TestProperty_CVProcessed_Independence verifies that applying a CV processed event for
// one user doesn't affect other users' CVs.
func TestProperty_CVProcessed_Independence(t *testing.T) {
	rapid.Check(t, func(t *rapid.T) {
		evt1 := genCVProcessedEvent().Draw(t, "event1")
		evt2 := genCVProcessedEvent().Draw(t, "event2")

		// Ensure different user IDs
		if evt1.UserID == evt2.UserID {
			evt2.UserID = evt1.UserID + "-other"
		}

		rm := NewReadModel()

		// Apply first event
		rm.ApplyCVProcessed(evt1.UserID, evt1.FileID, evt1.StructuredData)

		// Apply second event for different user
		rm.ApplyCVProcessed(evt2.UserID, evt2.FileID, evt2.StructuredData)

		// First user should still have exactly 1 CV
		cvs1 := rm.GetProcessedCVs(evt1.UserID)
		if len(cvs1) != 1 {
			t.Fatalf("expected 1 CV for user1, got %d", len(cvs1))
		}
		if cvs1[0].FileID != evt1.FileID {
			t.Fatalf("user1 CV FileID changed: got %v want %v", cvs1[0].FileID, evt1.FileID)
		}

		// Second user should have exactly 1 CV
		cvs2 := rm.GetProcessedCVs(evt2.UserID)
		if len(cvs2) != 1 {
			t.Fatalf("expected 1 CV for user2, got %d", len(cvs2))
		}
		if cvs2[0].FileID != evt2.FileID {
			t.Fatalf("user2 CV FileID mismatch: got %v want %v", cvs2[0].FileID, evt2.FileID)
		}
	})
}

// TestProperty_JDAnalyzed_Independence verifies that applying a JD analyzed event for
// one JD doesn't affect other JDs.
func TestProperty_JDAnalyzed_Independence(t *testing.T) {
	rapid.Check(t, func(t *rapid.T) {
		evt1 := genJDAnalyzedEvent().Draw(t, "event1")
		evt2 := genJDAnalyzedEvent().Draw(t, "event2")

		// Ensure different JD IDs
		if evt1.JDID == evt2.JDID {
			evt2.JDID = evt1.JDID + "-other"
		}

		rm := NewReadModel()

		// Apply first event
		rm.ApplyJDAnalyzed(evt1.JDID, evt1.Competencies, evt1.Skills)

		// Apply second event for different JD
		rm.ApplyJDAnalyzed(evt2.JDID, evt2.Competencies, evt2.Skills)

		// First JD data should be unchanged
		jd1, ok1 := rm.GetJDAnalysis(evt1.JDID)
		if !ok1 {
			t.Fatal("expected jd1 to still exist")
		}
		if len(jd1.Competencies) != len(evt1.Competencies) {
			t.Fatalf("jd1 Competencies changed: got %d want %d", len(jd1.Competencies), len(evt1.Competencies))
		}
		for i, c := range evt1.Competencies {
			if jd1.Competencies[i] != c {
				t.Fatalf("jd1 Competencies[%d] changed: got %v want %v", i, jd1.Competencies[i], c)
			}
		}
		if len(jd1.Skills) != len(evt1.Skills) {
			t.Fatalf("jd1 Skills changed: got %d want %d", len(jd1.Skills), len(evt1.Skills))
		}
		for i, s := range evt1.Skills {
			if jd1.Skills[i] != s {
				t.Fatalf("jd1 Skills[%d] changed: got %v want %v", i, jd1.Skills[i], s)
			}
		}

		// Second JD data should also be correct
		jd2, ok2 := rm.GetJDAnalysis(evt2.JDID)
		if !ok2 {
			t.Fatal("expected jd2 to exist")
		}
		if jd2.JDID != evt2.JDID {
			t.Fatalf("jd2 JDID mismatch: got %v want %v", jd2.JDID, evt2.JDID)
		}
	})
}
