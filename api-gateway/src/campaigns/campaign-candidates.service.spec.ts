import { BadRequestException, GoneException } from '@nestjs/common';
import { CampaignCandidatesService } from './campaign-candidates.service';

/** TransactionManager stand-in: runs the work with a fake client, like execute(). */
function makeTx(client: object = { tag: 'client' }) {
  return {
    client,
    execute: jest.fn(async (work: (c: object) => Promise<unknown>) =>
      work(client),
    ),
  };
}

describe('CampaignCandidatesService.addCandidate', () => {
  it('rejects an expired campaign before opening a write transaction', async () => {
    const tx = makeTx();
    const campaignRepo = {
      findScopedOrFail: jest.fn().mockResolvedValue({
        id: 'campaign-1',
        organization_id: 'org-1',
        expires_at: new Date(Date.now() - 1_000),
      }),
    };
    const service = new CampaignCandidatesService(
      tx as any,
      campaignRepo as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
    );

    await expect(
      service.addCandidate('user-1', 'campaign-1', {
        email: 'candidate@example.com',
        full_name: 'Candidate',
      }),
    ).rejects.toBeInstanceOf(GoneException);
    expect(tx.execute).not.toHaveBeenCalled();
  });

  it('aborts the transaction when the campaign expires at the database write boundary', async () => {
    const tx = makeTx();
    const campaignRepo = {
      findScopedOrFail: jest.fn().mockResolvedValue({
        id: 'campaign-1',
        organization_id: 'org-1',
        expires_at: new Date(Date.now() + 60_000),
      }),
    };
    const candidateRepo = {
      upsertLowercasingEmail: jest
        .fn()
        .mockResolvedValue({ id: 'candidate-1' }),
      // The guarded association insert matched no row: campaign expired.
      attachToCampaignIfActive: jest.fn().mockResolvedValue(null),
    };
    const service = new CampaignCandidatesService(
      tx as any,
      campaignRepo as any,
      candidateRepo as any,
      {} as any,
      {} as any,
      {} as any,
    );

    await expect(
      service.addCandidate('user-1', 'campaign-1', {
        email: 'candidate@example.com',
        full_name: 'Candidate',
      }),
    ).rejects.toBeInstanceOf(GoneException);

    expect(candidateRepo.upsertLowercasingEmail).toHaveBeenCalledWith(
      expect.objectContaining({ organizationId: 'org-1' }),
      tx.client,
    );
    expect(candidateRepo.attachToCampaignIfActive).toHaveBeenCalledWith(
      tx.client,
      'campaign-1',
      'candidate-1',
    );
    // The exception propagates out of execute(), which is what rolls back.
    expect(tx.execute).toHaveBeenCalledTimes(1);
  });
});

describe('CampaignCandidatesService.confirmCandidateCvUpload', () => {
  const dto = {
    file_id: 'file-1',
    file_size: 100,
    original_filename: 'cv.pdf',
  };

  function setup(verifyUpload: jest.Mock) {
    const tx = makeTx();
    const candidateRepo = {
      isInCampaign: jest.fn().mockResolvedValue(true),
      setCv: jest.fn().mockResolvedValue(undefined),
    };
    const cvRepo = {
      upsertProcessingDocumentForCandidate: jest
        .fn()
        .mockResolvedValue(undefined),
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
      tx as any,
      {
        findScopedOrFail: jest
          .fn()
          .mockResolvedValue({ id: 'campaign-1', organization_id: 'org-1' }),
      } as any,
      candidateRepo as any,
      cvRepo as any,
      files as any,
      outbox as any,
    );
    return { service, tx, candidateRepo, cvRepo, outbox };
  }

  it('records the stored object size instead of the declared size', async () => {
    const { service, tx, cvRepo, candidateRepo, outbox } = setup(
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

    expect(cvRepo.upsertProcessingDocumentForCandidate).toHaveBeenCalledWith(
      tx.client,
      expect.objectContaining({ id: 'file-1', fileSize: 4242 }),
    );
    expect(candidateRepo.setCv).toHaveBeenCalledWith(
      tx.client,
      'campaign-1',
      'c-1',
      'file-1',
    );
    expect(outbox.publishEvent.mock.calls[0][1].payload.size).toBe(4242);
  });

  it('rejects before any write when the uploaded object fails verification', async () => {
    const { service, tx, outbox } = setup(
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
    expect(tx.execute).not.toHaveBeenCalled();
    expect(outbox.publishEvent).not.toHaveBeenCalled();
  });
});

describe('CampaignCandidatesService.listCandidates', () => {
  function setup() {
    const candidateRepo = { listRoster: jest.fn().mockResolvedValue([]) };
    const service = new CampaignCandidatesService(
      makeTx() as any,
      {
        findScopedOrFail: jest.fn().mockResolvedValue({ id: 'campaign-1' }),
      } as any,
      candidateRepo as any,
      {} as any,
      {} as any,
      {} as any,
    );
    return { candidateRepo, service };
  }

  it('keeps old callers working with a generous default page', async () => {
    const { candidateRepo, service } = setup();

    await service.listCandidates('user-1', 'campaign-1');

    expect(candidateRepo.listRoster).toHaveBeenCalledWith('campaign-1', 500, 0);
  });

  it('caps an explicit limit at the maximum page size', async () => {
    const { candidateRepo, service } = setup();

    await service.listCandidates('user-1', 'campaign-1', {
      limit: 50_000,
      offset: 1000,
    });

    expect(candidateRepo.listRoster).toHaveBeenCalledWith(
      'campaign-1',
      1000,
      1000,
    );
  });
});
