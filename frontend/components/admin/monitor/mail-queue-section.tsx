'use client';

import { useCallback, useEffect, useState } from 'react';
import { Card } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { Badge } from '@/components/ui/badge';
import { confirmModal } from '@/components/confirm-dialog';
import { showToast } from '@/components/toast-stack';
import { ErrorBanner, formatDateTime } from '@/components/admin/admin-ui';
import { getMailMonitor, manageMailQueue, type MailMonitor } from '@/features/mail/api';
import { useI18n } from '@/lib/i18n';

type QueueAction = 'pause' | 'resume' | 'retry-failed';

const QUEUE_COUNTERS = ['waiting', 'active', 'delayed', 'failed'] as const;

/** Mail worker + queue monitor with the queue actions (moved from the old mail-queue page). */
export function MailQueueSection() {
  const { t, locale } = useI18n();
  const [monitor, setMonitor] = useState<MailMonitor | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<QueueAction | null>(null);

  // State is written only in promise callbacks, never synchronously in the
  // mount effect (react-hooks/set-state-in-effect).
  const load = useCallback(
    () =>
      getMailMonitor().then(
        (next) => {
          setMonitor(next);
          setError(null);
        },
        (e: unknown) => setError(e instanceof Error ? e.message : t('admin.mail.loadError')),
      ),
    [t],
  );

  useEffect(() => {
    void load();
  }, [load]);

  async function run(action: QueueAction) {
    const ok = await confirmModal({
      title: t(`admin.mail.confirm.${action}.title`),
      description: t(`admin.mail.confirm.${action}.body`),
      confirmText: t(`admin.mail.action.${action}`),
      cancelText: t('admin.common.cancel'),
      variant: action === 'pause' ? 'destructive' : 'primary',
    });
    if (!ok) return;
    setBusy(action);
    try {
      await manageMailQueue(action);
      showToast(t('admin.mail.done'), 'success');
      await load();
    } catch (e) {
      showToast(e instanceof Error ? e.message : t('admin.mail.actionError'), 'error');
    } finally {
      setBusy(null);
    }
  }

  return (
    <div>
      <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-[15px] font-semibold text-foreground">{t('adminConsole.mail.queue')}</h2>
        <div className="flex flex-wrap gap-2">
          <Button size="sm" variant="secondary" loading={busy === 'pause'} onClick={() => void run('pause')}>
            {t('admin.mail.action.pause')}
          </Button>
          <Button size="sm" variant="secondary" loading={busy === 'resume'} onClick={() => void run('resume')}>
            {t('admin.mail.action.resume')}
          </Button>
          <Button size="sm" loading={busy === 'retry-failed'} onClick={() => void run('retry-failed')}>
            {t('admin.mail.action.retry-failed')}
          </Button>
        </div>
      </div>
      {error && <ErrorBanner message={error} onRetry={() => void load()} />}
      {!monitor && !error ? (
        <Card className="space-y-3">
          <Skeleton className="h-5 w-40" />
          <Skeleton className="h-16 w-full" />
        </Card>
      ) : monitor ? (
        <div className="space-y-4">
          <Card className="flex flex-wrap items-center gap-3">
            <span className="text-[13px] text-muted">{t('admin.mail.worker')}</span>
            <Badge variant={monitor.workerOnline ? 'success' : 'destructive'}>
              {monitor.workerOnline ? t('admin.mail.online') : t('admin.mail.offline')}
            </Badge>
            <span className="text-[13px] text-muted">
              {t('admin.mail.oldestQueued', { time: formatDateTime(monitor.oldestQueued, locale) })}
            </span>
          </Card>
          <div className="grid grid-cols-2 gap-4 sm:grid-cols-4">
            {QUEUE_COUNTERS.map((key) => (
              <Card key={key} className="text-center">
                <p className="text-[24px] font-semibold tabular-nums">{monitor.queue?.[key] ?? 0}</p>
                <p className="text-[12px] text-muted">{t(`admin.mail.queue.${key}`)}</p>
              </Card>
            ))}
          </div>
          <div className="grid grid-cols-2 gap-4 sm:grid-cols-3 lg:grid-cols-5">
            <Card className="text-center">
              <p className="text-[20px] font-semibold tabular-nums">{monitor.sent ?? 0}</p>
              <p className="text-[12px] text-muted">{t('admin.mail.sent')}</p>
            </Card>
            <Card className="text-center">
              <p className="text-[20px] font-semibold tabular-nums">{monitor.delivered}</p>
              <p className="text-[12px] text-muted">{t('admin.mail.delivered')}</p>
            </Card>
            <Card className="text-center">
              <p className="text-[20px] font-semibold tabular-nums">{monitor.failed}</p>
              <p className="text-[12px] text-muted">{t('admin.mail.failed')}</p>
            </Card>
            <Card className="text-center">
              <p className="text-[20px] font-semibold tabular-nums">{Math.round(monitor.deliveryRate * 100)}%</p>
              <p className="text-[12px] text-muted">{t('admin.mail.deliveryRate')}</p>
              <p className="mt-0.5 text-[11px] text-muted/70">{t('admin.mail.deliveryRateHint')}</p>
            </Card>
            <Card className="text-center">
              <p className="text-[20px] font-semibold tabular-nums">{Math.round(monitor.bounceRate * 100)}%</p>
              <p className="text-[12px] text-muted">{t('admin.mail.bounceRate')}</p>
            </Card>
          </div>
        </div>
      ) : null}
    </div>
  );
}
