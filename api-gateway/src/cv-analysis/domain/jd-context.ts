/** Campaign + JD linked to a CV (via campaign_candidates / cv_import_items). */
export type CampaignJdContext = {
  campaign_id: string | null;
  campaign_title: string | null;
  jd_id: string | null;
  jd_text: string | null;
  has_jd: boolean;
};

/** Raw row shape the repository returns; fields may be null or missing. */
export type CampaignJdContextRow = {
  campaign_id?: string | null;
  campaign_title?: string | null;
  jd_id?: string | null;
  jd_text?: string | null;
};

export const EMPTY_CAMPAIGN_JD_CONTEXT: CampaignJdContext = {
  campaign_id: null,
  campaign_title: null,
  jd_id: null,
  jd_text: null,
  has_jd: false,
};

/**
 * Normalises the repository row: blank JD text counts as "no JD" so HR is
 * never offered an empty description to match against.
 */
export function toCampaignJdContext(
  row: CampaignJdContextRow | null,
): CampaignJdContext {
  if (!row) return { ...EMPTY_CAMPAIGN_JD_CONTEXT };

  const jdText =
    typeof row.jd_text === 'string' && row.jd_text.trim().length > 0
      ? row.jd_text.trim()
      : null;

  return {
    campaign_id: row.campaign_id ?? null,
    campaign_title: row.campaign_title ?? null,
    jd_id: row.jd_id ?? null,
    jd_text: jdText,
    has_jd: Boolean(jdText),
  };
}
