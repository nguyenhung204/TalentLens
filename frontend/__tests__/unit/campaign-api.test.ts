import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiRequestError } from '@/lib/api-client';
import {
  listCampaigns,
  uploadCampaignImportFile,
} from '@/features/campaigns/api';

describe('campaign API contract', () => {
  let fetchMock: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('encodes the organization id and returns the typed campaign list', async () => {
    const campaigns = [
      {
        id: 'campaign-1',
        title: 'Platform Engineer',
        status: 'draft',
        expires_at: null,
        language_preference: 'vi',
      },
    ];
    fetchMock.mockResolvedValueOnce(
      new Response(JSON.stringify(campaigns), { status: 200 }),
    );

    await expect(listCampaigns('org id/with spaces')).resolves.toEqual(campaigns);
    expect(fetchMock).toHaveBeenCalledWith(
      'http://localhost:3001/campaigns?organization_id=org+id%2Fwith+spaces',
      { credentials: 'include' },
    );
  });

  it('normalizes API validation failures into a typed error', async () => {
    fetchMock.mockResolvedValueOnce(
      new Response(JSON.stringify({ message: ['organization_id is invalid'] }), {
        status: 422,
      }),
    );

    await expect(listCampaigns('bad-org')).rejects.toMatchObject({
      name: 'ApiRequestError',
      message: 'organization_id is invalid',
      status: 422,
    } satisfies Partial<ApiRequestError>);
  });

  it('keeps the presigned upload sequence in one operation', async () => {
    const file = new File(['resume'], 'candidate.pdf', {
      type: 'application/pdf',
    });
    fetchMock
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            upload_url: 'https://storage.example/upload/candidate.pdf',
            file_id: 'file-1',
            import_item_id: 'item-1',
          }),
          { status: 200 },
        ),
      )
      .mockResolvedValueOnce(new Response(null, { status: 200 }))
      .mockResolvedValueOnce(new Response(null, { status: 204 }));

    await expect(
      uploadCampaignImportFile({
        campaignId: 'campaign/1',
        batchId: 'batch/1',
        file,
      }),
    ).resolves.toBeUndefined();

    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(fetchMock.mock.calls[0][0]).toBe(
      'http://localhost:3001/campaigns/campaign%2F1/cv-import/batches/batch%2F1/upload-url',
    );
    expect(fetchMock.mock.calls[1]).toEqual([
      'https://storage.example/upload/candidate.pdf',
      {
        method: 'PUT',
        headers: { 'Content-Type': 'application/pdf' },
        body: file,
      },
    ]);
    expect(fetchMock.mock.calls[2][0]).toBe(
      'http://localhost:3001/campaigns/campaign%2F1/cv-import/batches/batch%2F1/confirm',
    );
    expect(JSON.parse(fetchMock.mock.calls[2][1].body)).toEqual({
      import_item_id: 'item-1',
      file_id: 'file-1',
      file_size: file.size,
      original_filename: 'candidate.pdf',
    });
  });
});
