import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  generateCandidateInvite,
  listAggregatedCandidates,
} from '@/features/candidates/api';

describe('candidate API contract', () => {
  let fetchMock: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('adds campaign context while tolerating one unavailable candidate list', async () => {
    fetchMock
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify([
            {
              id: 'campaign-1',
              title: 'Backend',
              status: 'draft',
              expires_at: null,
              language_preference: 'en',
            },
            {
              id: 'campaign-2',
              title: 'Frontend',
              status: 'published',
              expires_at: '2026-10-01',
              language_preference: 'vi',
            },
          ]),
          { status: 200 },
        ),
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify([
            {
              candidate_id: 'candidate-1',
              full_name: 'Ada Lovelace',
              email: 'ada@example.com',
              phone: null,
              status: 'invited',
              invite_token: 'token-1',
              invite_status: 'sent',
              session_id: null,
              cv_document_id: null,
              cv_filename: null,
            },
          ]),
          { status: 200 },
        ),
      )
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ message: 'not available' }), { status: 503 }),
      );

    await expect(listAggregatedCandidates('org/1')).resolves.toEqual([
      expect.objectContaining({
        key: 'campaign-1:candidate-1',
        campaign_id: 'campaign-1',
        campaign_title: 'Backend',
        candidate_id: 'candidate-1',
      }),
    ]);
    expect(fetchMock.mock.calls[0][0]).toBe(
      'http://localhost:3001/campaigns?organization_id=org%2F1',
    );
    expect(fetchMock.mock.calls[2][0]).toBe(
      'http://localhost:3001/campaigns/campaign-2/candidates?limit=1000&offset=0',
    );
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
