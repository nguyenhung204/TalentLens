import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  CANDIDATE_PAGE_SIZE,
  MAX_CANDIDATE_PAGES,
  listAllCampaignCandidates,
  listCampaignCandidatesPage,
} from '@/features/candidates/api';

function rows(count: number, start = 0) {
  return Array.from({ length: count }, (_, i) => ({
    candidate_id: `c-${start + i}`,
    full_name: `Candidate ${start + i}`,
    email: `c${start + i}@example.com`,
    status: 'INVITED',
  }));
}

function json(body: unknown): Response {
  return new Response(JSON.stringify(body), { status: 200 });
}

describe('campaign candidate pagination', () => {
  let fetchMock: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('requests an explicit page and normalises rows', async () => {
    fetchMock.mockResolvedValueOnce(json(rows(2)));

    const page = await listCampaignCandidatesPage('camp/1', { limit: 50, offset: 100 });

    expect(fetchMock.mock.calls[0][0]).toBe(
      'http://localhost:3001/campaigns/camp%2F1/candidates?limit=50&offset=100',
    );
    expect(page.map((c) => c.status)).toEqual(['invited', 'invited']);
  });

  it('merges every page and stops at the first short page (3 pages)', async () => {
    fetchMock
      .mockResolvedValueOnce(json(rows(CANDIDATE_PAGE_SIZE, 0)))
      .mockResolvedValueOnce(json(rows(CANDIDATE_PAGE_SIZE, CANDIDATE_PAGE_SIZE)))
      .mockResolvedValueOnce(json(rows(7, 2 * CANDIDATE_PAGE_SIZE)));

    const all = await listAllCampaignCandidates('camp-1');

    expect(all).toHaveLength(2 * CANDIDATE_PAGE_SIZE + 7);
    expect(new Set(all.map((c) => c.candidate_id)).size).toBe(all.length);
    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(fetchMock.mock.calls.map((c) => String(c[0]).split('?')[1])).toEqual([
      `limit=${CANDIDATE_PAGE_SIZE}&offset=0`,
      `limit=${CANDIDATE_PAGE_SIZE}&offset=${CANDIDATE_PAGE_SIZE}`,
      `limit=${CANDIDATE_PAGE_SIZE}&offset=${2 * CANDIDATE_PAGE_SIZE}`,
    ]);
  });

  it('issues one more request when the last page is exactly full', async () => {
    fetchMock
      .mockResolvedValueOnce(json(rows(CANDIDATE_PAGE_SIZE)))
      .mockResolvedValueOnce(json([]));

    await expect(listAllCampaignCandidates('camp-1')).resolves.toHaveLength(
      CANDIDATE_PAGE_SIZE,
    );
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('stops at the named safety limit instead of looping forever', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    fetchMock.mockImplementation(async () => json(rows(CANDIDATE_PAGE_SIZE)));

    await listAllCampaignCandidates('camp-1');

    expect(fetchMock).toHaveBeenCalledTimes(MAX_CANDIDATE_PAGES);
  });

  it('propagates a failed page instead of returning a silently partial list', async () => {
    fetchMock
      .mockResolvedValueOnce(json(rows(CANDIDATE_PAGE_SIZE)))
      .mockResolvedValueOnce(new Response(JSON.stringify({ message: 'boom' }), { status: 500 }));

    await expect(listAllCampaignCandidates('camp-1')).rejects.toThrow('boom');
  });
});
