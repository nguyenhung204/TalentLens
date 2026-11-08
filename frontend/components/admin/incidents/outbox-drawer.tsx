'use client';

import Link from 'next/link';
import { RightDrawer, RightDrawerContent } from '@/components/ui/right-drawer';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { ErrorBanner, JsonBlock, formatDateTime } from '@/components/admin/admin-ui';
import { useOutboxEvent } from '@/hooks/admin/use-outbox';
import { adminErrorText } from '@/components/admin/people/admin-error-text';
import { useI18n } from '@/lib/i18n';
import { useConfirmedOutboxRetry } from './outbox-retry';

interface Props {
  id: string | null;
  onClose: () => void;
}

/** Outbox event detail: failure, attempts, redacted payload, retry. */
export function OutboxDrawer({ id, onClose }: Props) {
  const { t, locale } = useI18n();
  const { data: detail, isLoading, isError, error, refetch } = useOutboxEvent(id);
  const { retry, pendingId } = useConfirmedOutboxRetry();

  async function onRetry() {
    if (detail && (await retry(detail))) onClose();
  }

  return (
    <RightDrawer open={Boolean(id)} onOpenChange={(open) => !open && onClose()}>
      <RightDrawerContent title={t('adminConsole.outbox.detailTitle')} description={detail?.topic}>
        <div className="space-y-4 text-[13px]">
          {isError && (
            <ErrorBanner
              message={adminErrorText(t, error, 'adminConsole.outbox.loadError')}
              onRetry={() => void refetch()}
            />
          )}
          {isLoading && (
            <div className="space-y-3">
              <Skeleton className="h-4 w-40" />
              <Skeleton className="h-24 w-full" />
            </div>
          )}
          {detail && (
            <>
              <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1.5">
                <dt className="text-muted">{t('adminConsole.outbox.col.status')}</dt>
                <dd>{t(`adminConsole.outbox.status.${detail.status}`)}</dd>
                <dt className="text-muted">{t('adminConsole.outbox.col.eventType')}</dt>
                <dd className="font-mono text-[12px]">{detail.eventType}</dd>
                <dt className="text-muted">{t('adminConsole.outbox.aggregate')}</dt>
                <dd className="break-all font-mono text-[11px]">
                  {detail.aggregateType} · {detail.aggregateId}
                </dd>
                <dt className="text-muted">{t('adminConsole.outbox.col.retries')}</dt>
                <dd className="tabular-nums">{detail.retryCount}</dd>
                <dt className="text-muted">{t('adminConsole.outbox.col.createdAt')}</dt>
                <dd>{formatDateTime(detail.createdAt, locale)}</dd>
                <dt className="text-muted">{t('adminConsole.outbox.nextAttempt')}</dt>
                <dd>{formatDateTime(detail.nextAttemptAt, locale)}</dd>
                {detail.errorMessage && (
                  <>
                    <dt className="text-muted">{t('adminConsole.outbox.col.error')}</dt>
                    <dd className="break-words font-medium text-destructive">{detail.errorMessage}</dd>
                  </>
                )}
                {detail.openDeadLetterId && (
                  <>
                    <dt className="text-muted">{t('adminConsole.outbox.deadLetter')}</dt>
                    <dd>
                      <Link
                        href={`/admin/incidents/dead-letters?id=${encodeURIComponent(detail.openDeadLetterId)}`}
                        className="text-accent hover:underline"
                      >
                        {t('adminConsole.outbox.deadLetterOpen')}
                      </Link>
                    </dd>
                  </>
                )}
              </dl>
              <section className="space-y-1.5">
                <h3 className="text-[12px] font-semibold uppercase text-muted">{t('adminConsole.outbox.payload')}</h3>
                <p className="text-[11px] text-muted">{t('adminConsole.outbox.redactedNote')}</p>
                <JsonBlock value={detail.payload} />
              </section>
            </>
          )}
          {detail?.status === 'failed' && (
            <div className="sticky bottom-0 -mx-5 -mb-5 flex justify-end gap-2 border-t border-border bg-surface px-5 py-4">
              <Button loading={pendingId === detail.id} onClick={() => void onRetry()}>
                {t('adminConsole.outbox.retry')}
              </Button>
            </div>
          )}
        </div>
      </RightDrawerContent>
    </RightDrawer>
  );
}
