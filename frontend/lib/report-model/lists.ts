/** Internal helper shared by the report-model modules (not re-exported). */
import { stripReviewFlag } from './common';

export function readList(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value
    .map((item) => stripReviewFlag(String(item ?? '')))
    .filter((item) => item.length > 0);
}
