package workflow

import (
	"encoding/json"

	pb "github.com/ai-interview/generated"
)

// parseCVDataJSON maps stored CV structured JSON into the AI Service CVData proto.
func parseCVDataJSON(raw string) *pb.CVData {
	if raw == "" || raw == "{}" {
		return nil
	}
	var generic map[string]interface{}
	if err := json.Unmarshal([]byte(raw), &generic); err != nil {
		return &pb.CVData{RawText: raw}
	}
	out := &pb.CVData{RawText: raw}
	if skills, ok := generic["skills"].([]interface{}); ok {
		for _, s := range skills {
			if str, ok := s.(string); ok {
				out.Skills = append(out.Skills, str)
			}
		}
	}
	if exp, ok := generic["experience"].([]interface{}); ok {
		for _, e := range exp {
			switch v := e.(type) {
			case string:
				out.Experience = append(out.Experience, v)
			case map[string]interface{}:
				b, _ := json.Marshal(v)
				out.Experience = append(out.Experience, string(b))
			}
		}
	}
	if edu, ok := generic["education"].([]interface{}); ok {
		for _, e := range edu {
			switch v := e.(type) {
			case string:
				out.Education = append(out.Education, v)
			case map[string]interface{}:
				b, _ := json.Marshal(v)
				out.Education = append(out.Education, string(b))
			}
		}
	}
	return out
}
