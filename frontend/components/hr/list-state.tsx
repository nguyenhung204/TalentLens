'use client';

import { FunnelSimple, LockSimple } from '@phosphor-icons/react';
import { ApiRequestError } from '@/lib/api-client';
import { useI18n } from '@/lib/i18n';
import { Button } from '@/components/ui/button';
import { EmptyState } from '@/components/ui/empty-state';

/** 403 → no access to this organization; anything else → message + retry. */
export function ListError({ error, onRetry }: { error: unknown; onRetry: () => void }) {
  const { t } = useI18n();
  if (error instanceof ApiRequestError && error.status === 403) {
    return <EmptyState icon={<LockSimple size={28} />} title={t('hrViews.list.noAccess')} />;
  }
  return (
    <div role="alert" className="flex items-center gap-3 rounded-lg border border-destructive/30 px-4 py-3 text-[13px] text-destructive">
      <span>{error instanceof Error ? error.message : t('common.actionFailed')}</span>
      <Button size="xs" variant="secondary" onClick={onRetry}>{t('common.retry')}</Button>
    </div>
  );
}

/** Empty result for the current filters, with a way out. */
export function FilteredEmpty({ onClear }: { onClear?: () => void }) {
  const { t } = useI18n();
  return (
    <EmptyState
      icon={<FunnelSimple size={28} />}
      title={t('hrViews.list.noMatch')}
      action={onClear ? <Button size="sm" variant="secondary" onClick={onClear}>{t('hrViews.list.clearFilters')}</Button> : undefined}
    />
  );
}
