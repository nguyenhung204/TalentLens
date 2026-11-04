import {
  AI_PROPOSAL_TTL_SECONDS,
  isProposalQuotaExhausted,
  MAX_AI_QUESTION_PROPOSALS,
  remainingProposals,
} from './proposal-quota';

describe('proposal-quota', () => {
  it('keeps the legacy constants', () => {
    expect(MAX_AI_QUESTION_PROPOSALS).toBe(3);
    expect(AI_PROPOSAL_TTL_SECONDS).toBe(86400);
  });

  it('remaining never goes below 0', () => {
    expect(remainingProposals(0)).toBe(3);
    expect(remainingProposals(1)).toBe(2);
    expect(remainingProposals(3)).toBe(0);
    expect(remainingProposals(9)).toBe(0);
  });

  it('quota is exhausted at MAX', () => {
    expect(isProposalQuotaExhausted(2)).toBe(false);
    expect(isProposalQuotaExhausted(3)).toBe(true);
    expect(isProposalQuotaExhausted(4)).toBe(true);
  });
});
