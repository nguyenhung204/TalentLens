/** Lifetime of the scoped interview JWT issued on claim (owned by auth/, which revocation also reads). */
export { SCOPED_SESSION_TTL_SECONDS } from '../../auth/token-lifetimes';

/** Default invite lifetime when HR does not request an explicit expiry. */
export const DEFAULT_INVITE_TTL_MS = 7 * 24 * 60 * 60 * 1000;

export type CampaignExpiry = Date | string | null | undefined;

/**
 * Invite expiry = min(campaign expiry, requested expiry); requested defaults to
 * now + 7 days. Returned as an ISO string for the repository insert.
 */
export function resolveInviteExpiry(
  campaignExpiresAt: CampaignExpiry,
  requestedExpiresAt: string | undefined,
  now: number = Date.now(),
): string {
  const requestedExpiry = requestedExpiresAt
    ? new Date(requestedExpiresAt)
    : new Date(now + DEFAULT_INVITE_TTL_MS);
  const campaignExpiry = campaignExpiresAt ? new Date(campaignExpiresAt) : null;
  return new Date(
    campaignExpiry && campaignExpiry.getTime() < requestedExpiry.getTime()
      ? campaignExpiry.getTime()
      : requestedExpiry.getTime(),
  ).toISOString();
}

/** True once the invite's expiry instant has been reached (inclusive). */
export function isInviteExpired(
  expiresAt: Date | string,
  now: number = Date.now(),
): boolean {
  return new Date(expiresAt).getTime() <= now;
}

export interface SnapshotQuestionSource {
  question_text: string;
  expected_answer: string | null;
  language: string;
  source: string;
  sort_order: number | null;
  question_bank_item_id: string | null;
}

export interface SnapshotQuestion {
  question_text: string;
  expected_answer: string;
  language: string;
  source: string;
  sort_order: number;
  question_bank_item_id: string | null;
}

/** Freeze the campaign questions into the invite's `questions_snapshot`. */
export function buildQuestionsSnapshot(
  questions: readonly SnapshotQuestionSource[],
): SnapshotQuestion[] {
  return questions.map((q, index) => ({
    question_text: q.question_text,
    expected_answer: q.expected_answer ?? '',
    language: q.language,
    source: q.source,
    sort_order: q.sort_order ?? index,
    question_bank_item_id: q.question_bank_item_id,
  }));
}
