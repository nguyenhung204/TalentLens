'use client';

import { ArrowsClockwise } from '@phosphor-icons/react';
import { Button } from '@/components/ui/button';
import { ErrorBanner, PageHeader, formatDateTime } from '@/components/admin/admin-ui';
import { useOpsStatus } from '@/hooks/admin/use-ops-status';
import { useI18n } from '@/lib/i18n';

/**
 * Shared header of the monitor pages: title, last snapshot time, manual
 * refresh of the shared status query and a banner when that query fails
 * (the rest of the page keeps rendering).
 */
export function MonitorHeader({
  title,
  subtitle,
  actions,
}: {
  title: string;
  subtitle?: string;
  actions?: React.ReactNode;
}) {
  const { t, locale } = useI18n();
  const { data, error, isFetching, refetch } = useOpsStatus();
  return (
    <>
      <PageHeader
        title={title}
        subtitle={subtitle}
        actions={
          <>
            {data && (
              <span className="text-[12px] text-muted">
                {t('admin.system.updatedAt', { time: formatDateTime(data.collectedAt, locale) })}
              </span>
            )}
            {actions}
            <Button size="sm" variant="secondary" loading={isFetching} onClick={() => void refetch()}>
              <ArrowsClockwise size={14} aria-hidden="true" /> {t('admin.common.refresh')}
            </Button>
          </>
        }
      />
      {error && <ErrorBanner message={t('admin.system.loadError')} onRetry={() => void refetch()} />}
    </>
  );
}
