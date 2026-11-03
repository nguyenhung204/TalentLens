import { ReleaseDesignUseCase } from './release-design.use-case';

describe('ReleaseDesignUseCase', () => {
  it('audits the release inside the same transaction', async () => {
    const client = { tag: 'tx-client' };
    const released = {
      id: 'version-1',
      design_id: 'design-1',
      design_name: 'Thanh lịch',
      version_number: 2,
      style: 'classic',
      language: 'vi',
    };
    const repository = {
      releaseVersion: jest.fn().mockResolvedValue(released),
    };
    const transaction = {
      execute: jest.fn((callback: (c: unknown) => unknown) => callback(client)),
    };
    const audit = { record: jest.fn().mockResolvedValue(undefined) };
    const useCase = new ReleaseDesignUseCase(
      transaction as never,
      repository as never,
      audit as never,
    );

    await expect(useCase.execute('version-1', 'admin-1')).resolves.toBe(
      released,
    );
    expect(audit.record).toHaveBeenCalledWith(
      expect.objectContaining({
        actorUserId: 'admin-1',
        action: 'mail_design.release',
        entityType: 'mail_design_version',
        entityId: 'version-1',
      }),
      client,
    );
  });

  it('does not audit a release that changed nothing', async () => {
    const repository = { releaseVersion: jest.fn().mockResolvedValue(null) };
    const transaction = {
      execute: jest.fn((callback: (c: unknown) => unknown) => callback({})),
    };
    const audit = { record: jest.fn() };
    const useCase = new ReleaseDesignUseCase(
      transaction as never,
      repository as never,
      audit as never,
    );

    await expect(useCase.execute('version-1', 'admin-1')).rejects.toThrow(
      'Only a draft mail design can be released',
    );
    expect(audit.record).not.toHaveBeenCalled();
  });

  it('works without an audit service (optional dependency)', async () => {
    const released = { id: 'v' };
    const repository = {
      releaseVersion: jest.fn().mockResolvedValue(released),
    };
    const transaction = {
      execute: jest.fn((callback: (c: unknown) => unknown) => callback({})),
    };
    const useCase = new ReleaseDesignUseCase(
      transaction as never,
      repository as never,
    );
    await expect(useCase.execute('v', 'admin-1')).resolves.toBe(released);
  });
});
