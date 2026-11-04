/** Pure rules for the CV import flow (statuses, contact normalization, object cleanup). */

export const CONFIRMABLE_IMPORT_STATUSES: readonly string[] = [
  'needs_review',
  'ready',
  'duplicate',
];

export function isConfirmableImportStatus(status: string): boolean {
  return CONFIRMABLE_IMPORT_STATUSES.includes(status);
}

export function isConfirmedImportItem(status: string): boolean {
  return status === 'confirmed';
}

export interface DraftContactInput {
  email: string;
  full_name: string;
  phone?: string | null;
}

export interface NormalizedContact {
  email: string;
  fullName: string;
  phone: string | null;
}

/** Lower-cased trimmed email, trimmed name, trimmed phone or null. */
export function normalizeDraftContact(
  input: DraftContactInput,
): NormalizedContact {
  return {
    email: input.email.trim().toLowerCase(),
    fullName: input.full_name.trim(),
    phone: input.phone?.trim() ?? null,
  };
}

/**
 * Object to delete after an import item is removed: the stored document path
 * when known, otherwise the import-batch upload path derived from file_id,
 * or null when there is nothing to delete.
 */
export function importObjectPathToDelete(
  row: { minio_path: string | null; file_id: string | null },
  buildImportBatchPath: (fileId: string) => string,
): string | null {
  return (
    row.minio_path ?? (row.file_id ? buildImportBatchPath(row.file_id) : null)
  );
}
