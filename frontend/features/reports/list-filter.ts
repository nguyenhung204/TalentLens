import type { ReportListItem } from './types';

export type TagFilter = 'all' | 'GREEN' | 'YELLOW' | 'RED' | 'NONE';
export const TAG_FILTERS: TagFilter[] = ['all', 'GREEN', 'YELLOW', 'RED', 'NONE'];

/** Normalised integrity tag of a list row; NONE while the worker has not run. */
export function reportIntegrityTag(report: Pick<ReportListItem, 'integrity_tag'>): Exclude<TagFilter, 'all'> {
  const tag = (report.integrity_tag ?? '').toUpperCase();
  return tag === 'GREEN' || tag === 'YELLOW' || tag === 'RED' ? tag : 'NONE';
}

export function filterReportsByTag(reports: ReportListItem[], filter: TagFilter): ReportListItem[] {
  return filter === 'all' ? reports : reports.filter((report) => reportIntegrityTag(report) === filter);
}
