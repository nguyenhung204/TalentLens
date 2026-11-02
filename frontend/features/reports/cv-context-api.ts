import { apiFetch } from '@/lib/api-client';

/** Campaign context the CV briefing needs (JD presence, title, text). */
export interface CvCampaignContext {
  has_jd?: boolean;
  campaign_id?: string | null;
  campaign_title?: string | null;
  jd_text?: unknown;
}

/**
 * GET /cv/:id/campaign-context. On a non-2xx response throws the server's
 * `message`, or `fallbackMessage` when the body has none.
 */
export async function fetchCvCampaignContext(
  cvId: string,
  fallbackMessage: string,
): Promise<CvCampaignContext> {
  const res = await apiFetch(`/cv/${cvId}/campaign-context`);
  if (!res.ok) {
    const body = await res.json().catch(() => ({}));
    throw new Error(body.message || fallbackMessage);
  }
  return res.json();
}
