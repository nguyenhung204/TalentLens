'use client';

import type { ReactNode } from 'react';
import Link from 'next/link';
import { Buildings, FunnelSimple, LockSimple, WarningCircle } from '@phosphor-icons/react';
import { ApiRequestError } from '@/lib/api-client';
import { useI18n, type TranslationKey } from '@/lib/i18n';
import { Button } from '@/components/ui/button';
import { EmptyState } from '@/components/ui/empty-state';

/**
 * Short sentence for an API failure, chosen by HTTP status, so HR never sees
 * raw server text ("Too Many Requests", "Campaign not found").
 */
export function errorMessageKey(error: unknown, fallback: TranslationKey = 'hrViews.err.load'): TranslationKey {
  const status = error instanceof ApiRequestError ? error.status : 0;
  if (status === 403) return 'hrViews.list.noAccess';
  if (status === 404) return 'hrViews.err.notFound';
  if (status === 429) return 'hrViews.err.throttled';
  if (status >= 500) return 'hrViews.err.server';
  return fallback;
}

/** Raw server text, kept for the tooltip only. */
function rawMessage(error: unknown): string | undefined {
  return error instanceof Error && error.message ? error.message : undefined;
}

/** 403 → no access to this organization; anything else → short message + retry. */
export function ListError({ error, onRetry }: { error: unknown; onRetry: () => void }) {
  const { t } = useI18n();
  if (error instanceof ApiRequestError && error.status === 403) {
    return <EmptyState icon={<LockSimple size={28} />} title={t('hrViews.list.noAccess')} />;
  }
  return (
    <div role="alert" className="flex items-center gap-3 rounded-lg border border-destructive/30 px-4 py-3 text-[13px] text-destructive">
      <span title={rawMessage(error)}>{t(errorMessageKey(error))}</span>
      <Button size="xs" variant="secondary" onClick={onRetry}>{t('common.retry')}</Button>
    </div>
  );
}

/** A background refresh failed while older data is still on screen: keep the data, say so. */
export function RefreshError({ error, onRetry }: { error: unknown; onRetry: () => void }) {
  const { t } = useI18n();
  return (
    <div role="status" className="flex items-center gap-2 rounded-md border border-border bg-surface px-3 py-1.5 text-[12px] text-muted">
      <WarningCircle size={14} className="shrink-0 text-destructive" aria-hidden />
      <span title={rawMessage(error)}>{t('hrViews.list.refreshFailed')}</span>
      <Button size="xs" variant="ghost" onClick={onRetry}>{t('common.retry')}</Button>
    </div>
  );
}

/** Empty result for the current filters, with a way out. */
export function FilteredEmpty({ onClear, title }: { onClear?: () => void; title?: string }) {
  const { t } = useI18n();
  return (
    <EmptyState
      icon={<FunnelSimple size={28} />}
      title={title ?? t('hrViews.list.noMatch')}
      action={onClear ? <Button size="sm" variant="secondary" onClick={onClear}>{t('hrViews.list.clearFilters')}</Button> : undefined}
    />
  );
}

/** "Xoá lọc" only when a filter is really on; otherwise the page's own first-run empty state. */
export function ListEmpty({ filtered, onClear, empty }: { filtered: boolean; onClear?: () => void; empty: ReactNode }) {
  return filtered ? <FilteredEmpty onClear={onClear} /> : <>{empty}</>;
}

/** The account belongs to no organization yet: nothing can be listed. */
export function NoOrgEmpty() {
  const { t } = useI18n();
  return (
    <EmptyState
      icon={<Buildings size={28} />}
      title={t('settings.noOrg')}
      action={
        <Button asChild size="sm" variant="secondary">
          <Link href="/jobs">{t('settings.openJobs')}</Link>
        </Button>
      }
    />
  );
}
