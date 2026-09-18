export interface CvDocument {
  id: string;
  user_id: string;
  minio_path: string;
  original_filename: string | null;
  file_size: number;
  upload_timestamp: string;
  processing_status: string;
  structured_data: unknown | null;
  created_at: string;
}

export interface CvUploadResponse {
  upload_url: string;
  file_id: string;
  minio_path: string;
  expires_in_seconds: number;
}

export interface CvProcessedEvent {
  userId: string;
  fileId: string;
  structuredData: Record<string, unknown>;
  candidateId?: string;
  campaignId?: string;
}
