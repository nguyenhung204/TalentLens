export interface FileMetadata {
  id: string;
  user_id: string;
  minio_path: string;
  file_size: number;
  upload_timestamp: string;
  processing_status: string;
  structured_data: unknown | null;
  created_at: string;
}

export interface PresignedUrlResponse {
  upload_url: string;
  file_id: string;
  minio_path: string;
  expires_in_seconds: number;
}

export interface DownloadUrlResponse {
  download_url: string;
  file_id: string;
  minio_path: string;
  expires_in_seconds: number;
}
