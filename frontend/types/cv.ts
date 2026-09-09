/** A compact, display-oriented CV projection returned by the API. */
export interface CvStructuredPreview {
  summary?: string[];
  skills?: string[];
  experience?: string[];
  education?: string[];
  projects?: string[];
  contact_info?: string[];
}
