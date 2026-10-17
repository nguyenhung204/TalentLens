import { BadRequestException, GoneException } from '@nestjs/common';
import { CampaignCandidatesService } from './campaign-candidates.service';

describe('CampaignCandidatesService.addCandidate', () => {
  it('rejects an expired campaign before opening a write transaction', async () => {
    const db = { getClient: jest.fn() };
    const campaignRepo = {
      findScopedOrFail: jest.fn().mockResolvedValue({
        id: 'campaign-1',
        organization_id: 'org-1',
        expires_at: new Date(Date.now() - 1_000),
      }),
    };
    const service = new CampaignCandidatesService(
      db as any,
      campaignRepo as any,
      {} as any,
      {} as any,
    );

    await expect(
      service.addCandidate('user-1', 'campaign-1', {
        email: 'candidate@example.com',
        full_name: 'Candidate',
      }),
    ).rejects.toBeInstanceOf(GoneException);
    expect(db.getClient).not.toHaveBeenCalled();
  });

  it('rolls back when the campaign expires at the database write boundary', async () => {
    const client = {
      query: jest
        .fn()
        .mockResolvedValueOnce({ rows: [] }) // BEGIN
        .mockResolvedValueOnce({ rows: [{ id: 'candidate-1' }] })
        .mockResolvedValueOnce({ rows: [] }) // guarded association insert
        .mockResolvedValueOnce({ rows: [] }), // ROLLBACK
      release: jest.fn(),
    };
    const db = { getClient: jest.fn().mockResolvedValue(client) };
    const campaignRepo = {
      findScopedOrFail: jest.fn().mockResolvedValue({
        id: 'campaign-1',
        organization_id: 'org-1',
        expires_at: new Date(Date.now() + 60_000),
      }),
    };
    const service = new CampaignCandidatesService(
      db as any,
      campaignRepo as any,
      {} as any,
      {} as any,
    );

    await expect(
      service.addCandidate('user-1', 'campaign-1', {
        email: 'candidate@example.com',
        full_name: 'Candidate',
      }),
    ).rejects.toBeInstanceOf(GoneException);

    expect(String(client.query.mock.calls[2][0])).toContain(
      'expires_at > clock_timestamp()',
    );
    expect(client.query.mock.calls.at(-1)?.[0]).toBe('ROLLBACK');
    expect(client.query).not.toHaveBeenCalledWith('COMMIT');
    expect(client.release).toHaveBeenCalled();
  });
});

describe('CampaignCandidatesService.confirmCandidateCvUpload', () => {
  const dto = {
    file_id: 'file-1',
    file_size: 100,
    original_filename: 'cv.pdf',
  };

  function setup(verifyUpload: jest.Mock) {
    const client = {
      query: jest.fn().mockResolvedValue({ rows: [] }),
      release: jest.fn(),
    };
    const db = {
      query: jest.fn().mockResolvedValue({ rows: [{ '?column?': 1 }] }),
      getClient: jest.fn().mockResolvedValue(client),
    };
    const files = {
      buildOrgCvMinioPath: jest
        .fn()
        .mockReturnValue(
          's3://interview-platform/orgs/org-1/candidates/c-1/cvs/file-1.pdf',
        ),
      verifyUpload,
    };
    const outbox = { publishEvent: jest.fn() };
    const service = new CampaignCandidatesService(
      db as any,
      {
        findScopedOrFail: jest
          .fn()
          .mockResolvedValue({ id: 'campaign-1', organization_id: 'org-1' }),
      } as any,
      files as any,
      outbox as any,
    );
    return { service, db, client, outbox };
  }

  it('records the stored object size instead of the declared size', async () => {
    const { service, client, outbox } = setup(
      jest
        .fn()
        .mockResolvedValue({ size: 4242, contentType: 'application/pdf' }),
    );

    await service.confirmCandidateCvUpload(
      'user-1',
      'campaign-1',
      'c-1',
      dto as any,
    );

    const insert = client.query.mock.calls.find(([sql]) =>
      String(sql).includes('INSERT INTO cv_documents'),
    );
    expect(insert?.[1][6]).toBe(4242);
    expect(outbox.publishEvent.mock.calls[0][1].payload.size).toBe(4242);
  });

  it('rejects before any write when the uploaded object fails verification', async () => {
    const { service, db, outbox } = setup(
      jest.fn().mockRejectedValue(new BadRequestException('too big')),
    );

    await expect(
      service.confirmCandidateCvUpload(
        'user-1',
        'campaign-1',
        'c-1',
        dto as any,
      ),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(db.getClient).not.toHaveBeenCalled();
    expect(outbox.publishEvent).not.toHaveBeenCalled();
  });
});

describe('CampaignCandidatesService.listCandidates', () => {
  function setup() {
    const db = { query: jest.fn().mockResolvedValue({ rows: [] }) };
    const service = new CampaignCandidatesService(
      db as any,
      {
        findScopedOrFail: jest.fn().mockResolvedValue({ id: 'campaign-1' }),
      } as any,
      {} as any,
      {} as any,
    );
    return { db, service };
  }

  it('keeps old callers working with a generous default page', async () => {
    const { db, service } = setup();

    await service.listCandidates('user-1', 'campaign-1');

    const [sql, params] = db.query.mock.calls[0];
    expect(sql).toContain('LIMIT $2 OFFSET $3');
    expect(params).toEqual(['campaign-1', 500, 0]);
  });

  it('caps an explicit limit at the maximum page size', async () => {
    const { db, service } = setup();

    await service.listCandidates('user-1', 'campaign-1', {
      limit: 50_000,
      offset: 1000,
    });

    expect(db.query.mock.calls[0][1]).toEqual(['campaign-1', 1000, 1000]);
  });
});
