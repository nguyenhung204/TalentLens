/** Pure campaign lifecycle rules shared by the campaign use-cases. */

const DRAFT = 'draft';
const PUBLISHED = 'published';

/** Only draft campaigns accept metadata edits (title, JD, expiry, ...). */
export function isDraftEditable(status: string): boolean {
  return status === DRAFT;
}

/** Only a draft can be published. */
export function isPublishable(status: string): boolean {
  return status === DRAFT;
}

/** Questions may be edited while the campaign is a draft or already published. */
export function isQuestionEditable(status: string): boolean {
  return status === DRAFT || status === PUBLISHED;
}

/** CV import batches are only allowed for draft or published campaigns. */
export function acceptsCvImport(status: string): boolean {
  return status === DRAFT || status === PUBLISHED;
}

export function totalPages(total: number, pageSize: number): number {
  return Math.ceil(total / pageSize);
}
