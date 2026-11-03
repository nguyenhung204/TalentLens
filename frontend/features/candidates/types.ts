export interface CampaignCandidate {
  candidate_id: string;
  full_name: string;
  email: string;
  phone: string | null;
  status: string;
  invite_id?: string | null;
  invite_token: string | null;
  invite_status: string | null;
  invite_expires_at: string | null;
  session_id: string | null;
  cv_document_id: string | null;
  cv_filename: string | null;
}

/** Candidate enriched with its campaign context for organization-wide lists. */
export interface AggregatedCandidate extends CampaignCandidate {
  key: string;
  campaign_id: string;
  campaign_title: string;
  campaign_status: string;
  campaign_expires_at: string | null;
}

export interface CreateCampaignCandidateInput {
  email: string;
  full_name: string;
  phone?: string;
}

export interface AddCandidateInput extends CreateCampaignCandidateInput {
  campaignId: string;
}

export interface GenerateCandidateInviteInput {
  campaignId: string;
  candidateId: string;
  expiresAt: string | null;
}

export interface GeneratedCandidateInvite {
  candidateId: string;
  inviteId: string;
  inviteUrl: string;
}

export interface InvitationEmailDraft {
  subject: string;
  body: string;
}

export interface CandidateCvUploadTarget {
  upload_url: string;
  file_id: string;
}

export interface CandidateCvUploadInput {
  campaignId: string;
  candidateId: string;
  file: File;
}

/** One row of the candidate's own interview history (candidate home). */
export interface InterviewHistoryItem {
  id: string;
  title: string;
  company_name: string;
  status: string;
  created_at: string;
  completed_at: string | null;
  duration_seconds: number | null;
}

/** The signed-in user's own profile (candidate home). */
export interface UserProfile {
  id?: string;
  user_id?: string;
  full_name?: string | null;
  phone?: string | null;
  bio?: string | null;
}

export interface UpdateUserProfileInput {
  full_name: string;
  phone: string | null;
  bio: string | null;
}
