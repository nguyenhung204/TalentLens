/**
 * Usage counter for AI question proposals (implemented by RedisProposalQuota).
 * Both methods are best-effort: without a backing store `used` is 0 and
 * `increment` reports 1.
 */
export interface ProposalQuotaPort {
  used(userId: string, campaignId: string): Promise<number>;
  increment(userId: string, campaignId: string): Promise<number>;
}

export const PROPOSAL_QUOTA = Symbol('PROPOSAL_QUOTA');
