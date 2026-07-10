package kafka

import (
	"sync"
	"time"
)

// ReadModel maintains a local read model for the Workflow Service, updated
// by consuming domain events from Kafka (CQRS pattern). This stores
// denormalized projections of data owned by the API Gateway.
type ReadModel struct {
	mu sync.RWMutex

	// UserProfiles maps userId -> latest profile fields.
	UserProfiles map[string]UserProfileProjection

	// ProcessedCVs maps userId -> list of processed CV data.
	ProcessedCVs map[string][]CVProcessedProjection

	// AnalyzedJDs maps jdId -> analysis result.
	AnalyzedJDs map[string]JDAnalyzedProjection
}

// UserProfileProjection represents the read model projection of a user profile change.
type UserProfileProjection struct {
	UserID    string            `json:"userId"`
	Fields    map[string]string `json:"fields"`
	UpdatedAt time.Time         `json:"updatedAt"`
}

// CVProcessedProjection represents the read model projection of a processed CV.
type CVProcessedProjection struct {
	UserID         string                 `json:"userId"`
	FileID         string                 `json:"fileId"`
	StructuredData map[string]interface{} `json:"structuredData"`
	ProcessedAt    time.Time              `json:"processedAt"`
}

// JDAnalyzedProjection represents the read model projection of an analyzed job description.
type JDAnalyzedProjection struct {
	JDID         string   `json:"jdId"`
	Competencies []string `json:"competencies"`
	Skills       []string `json:"skills"`
	AnalyzedAt   time.Time `json:"analyzedAt"`
}

// NewReadModel creates an empty ReadModel.
func NewReadModel() *ReadModel {
	return &ReadModel{
		UserProfiles: make(map[string]UserProfileProjection),
		ProcessedCVs: make(map[string][]CVProcessedProjection),
		AnalyzedJDs:  make(map[string]JDAnalyzedProjection),
	}
}

// ApplyUserProfileChanged updates the read model with a user profile change event.
// Idempotent: applying the same event twice produces the same state.
func (rm *ReadModel) ApplyUserProfileChanged(userID string, fields map[string]string, timestamp time.Time) {
	rm.mu.Lock()
	defer rm.mu.Unlock()

	rm.UserProfiles[userID] = UserProfileProjection{
		UserID:    userID,
		Fields:    fields,
		UpdatedAt: timestamp,
	}
}

// ApplyCVProcessed updates the read model with a cv.processed event.
// Idempotent: checks fileID to avoid duplicates.
func (rm *ReadModel) ApplyCVProcessed(userID, fileID string, structuredData map[string]interface{}) {
	rm.mu.Lock()
	defer rm.mu.Unlock()

	// Check if this fileID is already stored (idempotent)
	existing := rm.ProcessedCVs[userID]
	for _, cv := range existing {
		if cv.FileID == fileID {
			return // Already applied
		}
	}

	rm.ProcessedCVs[userID] = append(rm.ProcessedCVs[userID], CVProcessedProjection{
		UserID:         userID,
		FileID:         fileID,
		StructuredData: structuredData,
		ProcessedAt:    time.Now(),
	})
}

// ApplyJDAnalyzed updates the read model with a job_description.analyzed event.
// Idempotent: overwrites existing entry for the same jdId.
func (rm *ReadModel) ApplyJDAnalyzed(jdID string, competencies, skills []string) {
	rm.mu.Lock()
	defer rm.mu.Unlock()

	rm.AnalyzedJDs[jdID] = JDAnalyzedProjection{
		JDID:         jdID,
		Competencies: competencies,
		Skills:       skills,
		AnalyzedAt:   time.Now(),
	}
}

// GetUserProfile returns the user profile projection for a given userId.
func (rm *ReadModel) GetUserProfile(userID string) (UserProfileProjection, bool) {
	rm.mu.RLock()
	defer rm.mu.RUnlock()
	profile, ok := rm.UserProfiles[userID]
	return profile, ok
}

// GetJDAnalysis returns the JD analysis projection for a given jdId.
func (rm *ReadModel) GetJDAnalysis(jdID string) (JDAnalyzedProjection, bool) {
	rm.mu.RLock()
	defer rm.mu.RUnlock()
	jd, ok := rm.AnalyzedJDs[jdID]
	return jd, ok
}

// GetProcessedCVs returns all processed CV projections for a given userId.
func (rm *ReadModel) GetProcessedCVs(userID string) []CVProcessedProjection {
	rm.mu.RLock()
	defer rm.mu.RUnlock()
	return rm.ProcessedCVs[userID]
}
