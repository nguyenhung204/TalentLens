/** AI question-proposal quota: at most 3 proposal rounds per user per campaign, per 24h. */

export const MAX_AI_QUESTION_PROPOSALS = 3;
export const AI_PROPOSAL_TTL_SECONDS = 86400; // 24 hours

export function remainingProposals(used: number): number {
  return Math.max(0, MAX_AI_QUESTION_PROPOSALS - used);
}

export function isProposalQuotaExhausted(used: number): boolean {
  return used >= MAX_AI_QUESTION_PROPOSALS;
}
