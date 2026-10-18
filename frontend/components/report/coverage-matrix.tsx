'use client';

import type { TFunction } from '@/lib/i18n';
import {
  coverageTone,
  questionLabel,
  toNumber,
} from '@/lib/report-model';
import type { CoverageItem } from '@/types/report';
import { Pill, TONE_DOT } from './primitives';

interface Props {
  t: TFunction;
  items: CoverageItem[];
  onPlay?: (startMs: number) => void;
  canPlay?: boolean;
}

function groupByAssigned(items: CoverageItem[]): [number, CoverageItem[]][] {
  const groups = new Map<number, CoverageItem[]>();
  for (const item of items) {
    const key = item.assigned_question_index ?? 0;
    const list = groups.get(key) ?? [];
    list.push(item);
    groups.set(key, list);
  }
  return [...groups.entries()].sort((a, b) => a[0] - b[0]);
}

export function CoverageMatrix({ t, items, onPlay, canPlay }: Props) {
  if (items.length === 0) {
    return (
      <p className="text-sm text-muted">{t('review.coveragePending')}</p>
    );
  }

  const grouped = groupByAssigned(items);

  return (
    <div className="space-y-5">
      {grouped.map(([assigned, group]) => (
        <div key={assigned || 'unassigned'}>
          {assigned > 0 && grouped.length > 1 && (
            <p className="mb-1 text-[11px] font-medium uppercase tracking-wide text-muted">
              {questionLabel(assigned, t)}
            </p>
          )}
          <ul className="divide-y divide-border">
            {group.map((item, index) => {
              const tone = coverageTone(item.status);
              const status = String(item.status || 'missing').toLowerCase();
              const source = item.source_question_index ?? 0;
              const cross = source > 0 && assigned > 0 && source !== assigned;
              const startMs = toNumber(item.start_ms);
              const playable = Boolean(
                canPlay && onPlay && startMs != null && startMs > 0,
              );

              return (
                <li
                  key={`${assigned}-${item.concept}-${index}`}
                  className="flex flex-wrap items-start justify-between gap-3 py-3"
                >
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span
                        className={`mt-0.5 h-1.5 w-1.5 shrink-0 rounded-full ${TONE_DOT[tone]}`}
                        aria-hidden
                      />
                      <span className="text-[13px] font-medium text-foreground">
                        {item.concept}
                      </span>
                      <Pill tone={tone}>
                        {t(`review.coverage.${status}` as 'review.coverage.covered')}
                      </Pill>
                      {cross && (
                        <span className="text-[11px] text-accent">
                          {t('review.extractedFromQuestion', {
                            index: source,
                          })}
                        </span>
                      )}
                    </div>
                    {item.quote ? (
                      <blockquote className="mt-1.5 border-l-2 border-border pl-3 text-[12.5px] text-muted">
                        {item.quote}
                      </blockquote>
                    ) : null}
                  </div>
                  {playable && (
                    <button
                      type="button"
                      onClick={() => onPlay?.(startMs as number)}
                      className="shrink-0 rounded-md border border-border px-2 py-1 text-[11px] font-medium text-foreground hover:bg-surface-raised"
                    >
                      {t('review.playEvidence')}
                    </button>
                  )}
                </li>
              );
            })}
          </ul>
        </div>
      ))}
    </div>
  );
}
