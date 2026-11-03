import { apiFetch } from '@/lib/api-client';
import type { CvStructuredPreview } from '@/types/cv';

export interface CvPreviewDocument {
  filename: string | null;
  /** Null when the CV has no structured data yet. */
  preview: CvStructuredPreview | null;
}

function asStringList(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value
    .map((item) => (typeof item === 'string' ? item : String(item ?? '')))
    .filter((s) => s.trim().length > 0);
}

/**
 * Fire the two requests behind the CV side panel (parsed document + signed
 * download URL) together. The bodies are read lazily and separately so a
 * caller keeps whatever it already applied if the second read fails.
 */
export async function requestCvPreview(fileId: string) {
  const [docRes, urlRes] = await Promise.all([
    apiFetch(`/cv/${fileId}`),
    apiFetch(`/files/${fileId}/download-url`),
  ]);

  return {
    /** Resolves to null when the gateway did not return the document. */
    async readDocument(): Promise<CvPreviewDocument | null> {
      if (!docRes.ok) return null;
      const doc = await docRes.json();
      const structured = doc.structured_data;
      return {
        filename: doc.original_filename ?? null,
        preview:
          structured && typeof structured === 'object'
            ? {
                summary: asStringList(structured.summary),
                skills: asStringList(structured.skills),
                experience: asStringList(structured.experience),
                education: asStringList(structured.education),
                projects: asStringList(structured.projects),
                contact_info: asStringList(structured.contact_info),
              }
            : null,
      };
    },
    /** Resolves to null when there is no download URL. */
    async readDownloadUrl(): Promise<string | null> {
      if (!urlRes.ok) return null;
      const body = await urlRes.json();
      return body.download_url ? (body.download_url as string) : null;
    },
  };
}
