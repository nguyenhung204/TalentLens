import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { loadCandidateReview } from '@/features/reports/api';

describe('report API repository', () => {
  let fetchMock: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('keeps optional report resources from making a candidate report fatal', async () => {
    fetchMock
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            id: 'campaign-1',
            title: 'Platform Engineer',
            status: 'published',
            expires_at: null,
            language_preference: 'en',
          }),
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
              status: 'completed',
              invite_token: null,
              invite_status: 'accepted',
              session_id: 'session-1',
              cv_document_id: null,
              cv_filename: null,
            },
          ]),
          { status: 200 },
        ),
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({ id: 'session-1', status: 'completed', questions: [] }),
          { status: 200 },
        ),
      )
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ chapters: [] }), { status: 200 }),
      )
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ message: 'consent retained elsewhere' }), {
          status: 503,
        }),
      )
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ entries: [] }), { status: 200 }),
      );

    const review = await loadCandidateReview('campaign-1', 'candidate-1');

    expect(review).toMatchObject({
      candidate: { candidate_id: 'candidate-1' },
      campaign: { id: 'campaign-1' },
      session: { id: 'session-1' },
      media: { chapters: [] },
      consent: { data: null, unavailable: true },
      audit: { data: { entries: [] }, unavailable: false },
    });
    expect(fetchMock).toHaveBeenCalledTimes(6);
  });
});
