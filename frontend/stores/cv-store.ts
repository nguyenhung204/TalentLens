import { create } from 'zustand';
import { apiFetch } from '@/lib/api-client';
import type { CvDocument, CvUploadResponse } from '@/types/cv';

export type UploadProgress = 'idle' | 'requesting-url' | 'uploading' | 'confirming' | 'done' | 'error';

export interface CvStore {
  documents: CvDocument[];
  isLoading: boolean;
  uploadProgress: UploadProgress;
  error: string | null;
  fetchDocuments: () => Promise<void>;
  uploadCv: (file: File) => Promise<void>;
}

export const useCvStore = create<CvStore>((set, get) => ({
  documents: [],
  isLoading: false,
  uploadProgress: 'idle',
  error: null,

  fetchDocuments: async () => {
    set({ isLoading: true, error: null });
    try {
      const response = await apiFetch('/cv');
      if (!response.ok) {
        const body = await response.json().catch(() => ({}));
        throw new Error(body.message || `Failed to fetch documents (${response.status})`);
      }
      const documents: CvDocument[] = await response.json();
      set({ documents, isLoading: false });
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Failed to fetch documents';
      set({ error: message, isLoading: false });
    }
  },

  uploadCv: async (file: File) => {
    set({ uploadProgress: 'requesting-url', error: null });

    try {
      // Step 1: Request presigned upload URL
      const urlResponse = await apiFetch('/cv/upload-url', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ filename: file.name, file_size: file.size }),
      });

      if (!urlResponse.ok) {
        const body = await urlResponse.json().catch(() => ({}));
        throw new Error(body.message || `Failed to get upload URL (${urlResponse.status})`);
      }

      const { upload_url, file_id }: CvUploadResponse = await urlResponse.json();

      // Step 2: Upload file to presigned URL
      set({ uploadProgress: 'uploading' });

      const uploadResponse = await fetch(upload_url, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/pdf' },
        body: file,
      });

      if (!uploadResponse.ok) {
        throw new Error(`File upload failed (${uploadResponse.status})`);
      }

      // Step 3: Confirm upload
      set({ uploadProgress: 'confirming' });

      const confirmResponse = await apiFetch('/cv/confirm-upload', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ file_id, file_size: file.size, original_filename: file.name }),
      });

      if (!confirmResponse.ok) {
        const body = await confirmResponse.json().catch(() => ({}));
        throw new Error(body.message || `Upload confirmation failed (${confirmResponse.status})`);
      }

      const newDocument: CvDocument = await confirmResponse.json();

      // Step 4: Success — add document to list
      set({
        uploadProgress: 'done',
        documents: [...get().documents, newDocument],
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Upload failed';
      set({ uploadProgress: 'error', error: message });
    }
  },
}));
