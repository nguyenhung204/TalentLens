'use client';

import { useI18n } from '@/lib/i18n';
import { FIT_FILTERS } from '@/lib/hr-list-params';
import type { FitFilter as FitValue } from '@/features/hr-views/types';
import { FilterChip } from './filter-chip';

/** Multi-select chips for the four fit bands plus "not interviewed". */
export function FitFilter({ value, onChange }: { value: FitValue[]; onChange: (next: FitValue[]) => void }) {
  const { t } = useI18n();
  function toggle(fit: FitValue) {
    const next = value.includes(fit) ? value.filter((v) => v !== fit) : [...value, fit];
    onChange(FIT_FILTERS.filter((f) => next.includes(f)));
  }
  return (
    <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label={t('fit.colHeader')}>
      {FIT_FILTERS.map((fit) => (
        <FilterChip key={fit} active={value.includes(fit)} onClick={() => toggle(fit)}>
          {fit === 'none' ? t('hrViews.list.notInterviewed') : t(`fit.level.${fit}`)}
        </FilterChip>
      ))}
    </div>
  );
}
