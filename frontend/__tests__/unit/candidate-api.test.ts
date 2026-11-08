import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { generateCandidateInvite } from '@/features/candidates/api';

describe('candidate API contract', () => {
  let fetchMock: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('keeps invite payload details at the candidate feature boundary', async () => {
    fetchMock.mockResolvedValueOnce(
      new Response(JSON.stringify({ invite_url: 'https://app.example/i/token-1' }), {
        status: 201,
      }),
    );

    await expect(
      generateCandidateInvite({
        campaignId: 'campaign/1',
        candidateId: 'candidate/1',
        expiresAt: null,
      }),
    ).resolves.toEqual({
      candidateId: 'candidate/1',
      inviteUrl: 'https://app.example/i/token-1',
    });
    expect(fetchMock.mock.calls[0][0]).toBe('http://localhost:3001/invites/prepare');
    expect(JSON.parse(fetchMock.mock.calls[0][1].body)).toEqual({
      campaign_id: 'campaign/1',
      candidate_id: 'candidate/1',
    });
  });
});
