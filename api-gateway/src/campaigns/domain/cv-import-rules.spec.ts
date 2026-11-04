import {
  CONFIRMABLE_IMPORT_STATUSES,
  importObjectPathToDelete,
  isConfirmableImportStatus,
  isConfirmedImportItem,
  normalizeDraftContact,
} from './cv-import-rules';

describe('cv-import-rules', () => {
  it('only needs_review / ready / duplicate items can be confirmed', () => {
    expect(CONFIRMABLE_IMPORT_STATUSES).toEqual([
      'needs_review',
      'ready',
      'duplicate',
    ]);
    for (const s of CONFIRMABLE_IMPORT_STATUSES) {
      expect(isConfirmableImportStatus(s)).toBe(true);
    }
    expect(isConfirmableImportStatus('extracting')).toBe(false);
    expect(isConfirmableImportStatus('confirmed')).toBe(false);
    expect(isConfirmedImportItem('confirmed')).toBe(true);
    expect(isConfirmedImportItem('ready')).toBe(false);
  });

  it('normalizes email (lower-case), name and phone (null when absent)', () => {
    expect(
      normalizeDraftContact({
        email: '  Jane@Example.com ',
        full_name: ' Jane Doe ',
        phone: ' 0900 ',
      }),
    ).toEqual({
      email: 'jane@example.com',
      fullName: 'Jane Doe',
      phone: '0900',
    });
    expect(normalizeDraftContact({ email: 'a@b.c', full_name: 'A' })).toEqual({
      email: 'a@b.c',
      fullName: 'A',
      phone: null,
    });
    expect(
      normalizeDraftContact({ email: 'a@b.c', full_name: 'A', phone: null })
        .phone,
    ).toBeNull();
  });

  it('picks the stored minio_path, else the import-batch path from file_id, else null', () => {
    const build = jest.fn((fileId: string) => `s3://b/${fileId}`);
    expect(
      importObjectPathToDelete({ minio_path: 's3://x', file_id: 'f' }, build),
    ).toBe('s3://x');
    expect(build).not.toHaveBeenCalled();
    expect(
      importObjectPathToDelete({ minio_path: null, file_id: 'f' }, build),
    ).toBe('s3://b/f');
    expect(
      importObjectPathToDelete({ minio_path: null, file_id: null }, build),
    ).toBeNull();
  });
});
