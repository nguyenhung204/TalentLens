import { CvImportService } from './cv-import.service';

/**
 * CvImportService is a facade over eight use-cases plus one repository
 * pass-through. Behaviour tests live in application/cv-import/*.use-case.spec.ts.
 */
function build() {
  const uc = () => ({ execute: jest.fn().mockResolvedValue('result') });
  const useCases = {
    createBatch: uc(),
    getBatch: uc(),
    removeItem: uc(),
    requestUploadUrl: uc(),
    confirmUpload: uc(),
    listItems: uc(),
    updateDraft: uc(),
    confirmDraft: uc(),
  };
  const importRepo = { hasPendingImports: jest.fn().mockResolvedValue(true) };
  const service = new CvImportService(
    importRepo as never,
    useCases.createBatch as never,
    useCases.getBatch as never,
    useCases.removeItem as never,
    useCases.requestUploadUrl as never,
    useCases.confirmUpload as never,
    useCases.listItems as never,
    useCases.updateDraft as never,
    useCases.confirmDraft as never,
  );
  return { service, useCases, importRepo };
}

const dto = { any: 'dto' } as never;

describe('CvImportService (facade)', () => {
  const cases: Array<[keyof ReturnType<typeof build>['useCases'], unknown[]]> =
    [
      ['createBatch', ['u', 'c']],
      ['getBatch', ['u', 'c', 'b']],
      ['removeItem', ['u', 'c', 'i']],
      ['requestUploadUrl', ['u', 'c', 'b', dto]],
      ['confirmUpload', ['u', 'c', 'b', dto]],
      ['listItems', ['u', 'c']],
      ['updateDraft', ['u', 'c', 'i', dto]],
      ['confirmDraft', ['u', 'c', 'i', dto]],
    ];

  it.each(cases)(
    '%s delegates to its use-case with the same arguments',
    async (method, args) => {
      const { service, useCases } = build();
      await expect((service as any)[method](...args)).resolves.toBe('result');
      expect(useCases[method].execute).toHaveBeenCalledTimes(1);
      expect(useCases[method].execute).toHaveBeenCalledWith(...args);
    },
  );

  it('hasPendingImports delegates to the repository', async () => {
    const { service, importRepo } = build();
    await expect(service.hasPendingImports('c')).resolves.toBe(true);
    expect(importRepo.hasPendingImports).toHaveBeenCalledWith('c');
  });
});
