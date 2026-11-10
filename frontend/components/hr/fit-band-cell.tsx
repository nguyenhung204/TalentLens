'use client';

import { FitMeter } from '@/components/report/primitives';
import { useI18n } from '@/lib/i18n';
import type { FitLevel } from '@/lib/report-model/fit';

/** Fit band label + meter. No raw score is ever shown; null means not interviewed yet. */
export function FitBandCell({ band }: { band: FitLevel | null }) {
  const { t } = useI18n();
  if (!band) {
    return <span className="text-[12px] text-muted">{t('hrViews.list.notInterviewed')}</span>;
  }
  return (
    <div className="w-28">
      <p className="text-[12px] font-medium text-foreground">{t(`fit.level.${band}`)}</p>
      <div className="mt-1"><FitMeter level={band} /></div>
    </div>
  );
}
