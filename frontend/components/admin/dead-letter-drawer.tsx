'use client';

import { useEffect, useState } from 'react';
import { RightDrawer, RightDrawerContent } from '@/components/ui/right-drawer';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { Textarea } from '@/components/ui/input';
import { Dialog, DialogContent } from '@/components/ui/dialog';
import { confirmModal } from '@/components/confirm-dialog';
import { showToast } from '@/components/toast-stack';
import { ErrorBanner, JsonBlock, formatDateTime } from '@/components/admin/admin-ui';
import { discardDeadLetter, getDeadLetter, replayDeadLetter } from '@/features/admin/api';
import type { DeadLetterDetail } from '@/features/admin/types';
import { useI18n } from '@/lib/i18n';

export const MIN_DISCARD_NOTE = 3;

interface Props {
  id: string | null;
  onClose: () => void;
  onChanged: () => void;
}

/** Detail drawer: failure reason, attempts, redacted payload/headers, replay & discard. */
export function DeadLetterDrawer({ id, onClose, onChanged }: Props) {
  const { t, locale } = useI18n();
  /** Results are keyed by id so a stale detail never shows for a new row. */
  const [loaded, setLoaded] = useState<{ id: string; detail: DeadLetterDetail } | null>(null);
  const [failed, setFailed] = useState<{ id: string; message: string } | null>(null);
  const detail = loaded && loaded.id === id ? loaded.detail : null;
  const error = failed && failed.id === id ? failed.message : null;
  const [busy, setBusy] = useState(false);
  const [discardOpen, setDiscardOpen] = useState(false);
  const [note, setNote] = useState('');

  useEffect(() => {
    if (!id) return;
    let cancelled = false;
    getDeadLetter(id)
      .then((d) => {
        if (!cancelled) setLoaded({ id, detail: d });
      })
      .catch((e: unknown) => {
        if (!cancelled) setFailed({ id, message: e instanceof Error ? e.message : t('admin.dlq.loadError') });
      });
    return () => {
      cancelled = true;
    };
  }, [id, t]);

  async function replay() {
    if (!detail) return;
    const ok = await confirmModal({
      title: t('admin.dlq.replayConfirmTitle'),
      description: t('admin.dlq.replayConfirmBody', { topic: detail.topic }),
      confirmText: t('admin.dlq.replay'),
      cancelText: t('admin.common.cancel'),
      variant: 'primary',
    });
    if (!ok) return;
    setBusy(true);
    try {
      await replayDeadLetter(detail.id);
      showToast(t('admin.dlq.replayed'), 'success');
      onChanged();
      onClose();
    } catch (e) {
      showToast(e instanceof Error ? e.message : t('admin.dlq.actionError'), 'error');
    } finally {
      setBusy(false);
    }
  }

  async function discard() {
    if (!detail || note.trim().length < MIN_DISCARD_NOTE) return;
    setBusy(true);
    try {
      await discardDeadLetter(detail.id, note.trim());
      showToast(t('admin.dlq.discarded'), 'success');
      setDiscardOpen(false);
      setNote('');
      onChanged();
      onClose();
    } catch (e) {
      showToast(e instanceof Error ? e.message : t('admin.dlq.actionError'), 'error');
    } finally {
      setBusy(false);
    }
  }

  return (
    <RightDrawer open={Boolean(id)} onOpenChange={(open) => !open && onClose()}>
      <RightDrawerContent title={t('admin.dlq.detailTitle')} description={detail?.topic}>
        <div className="flex-1 space-y-4 overflow-y-auto p-5 text-[13px]">
          {error && <ErrorBanner message={error} />}
          {!detail && !error && (
            <div className="space-y-3">
              <Skeleton className="h-4 w-40" />
              <Skeleton className="h-24 w-full" />
            </div>
          )}
          {detail && (
            <>
              <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1.5">
                <dt className="text-muted">{t('admin.dlq.reason')}</dt>
                <dd className="break-words font-medium text-destructive">{detail.errorMessage}</dd>
                <dt className="text-muted">{t('admin.dlq.attempts')}</dt>
                <dd>{detail.retryCount}</dd>
                <dt className="text-muted">{t('admin.dlq.failedAt')}</dt>
                <dd>{formatDateTime(detail.failedAt, locale)}</dd>
                <dt className="text-muted">{t('admin.dlq.source')}</dt>
                <dd>{detail.originService ?? detail.source}</dd>
                <dt className="text-muted">{t('admin.dlq.eventId')}</dt>
                <dd className="break-all font-mono text-[11px]">{detail.eventId}</dd>
                <dt className="text-muted">{t('admin.dlq.status')}</dt>
                <dd>{t(`admin.dlq.status.${detail.status}`)}</dd>
                {detail.replayCount > 0 && (
                  <>
                    <dt className="text-muted">{t('admin.dlq.replayCount')}</dt>
                    <dd>{detail.replayCount}</dd>
                  </>
                )}
                {detail.resolutionNote && (
                  <>
                    <dt className="text-muted">{t('admin.dlq.note')}</dt>
                    <dd className="break-words">{detail.resolutionNote}</dd>
                  </>
                )}
              </dl>
              <section className="space-y-1.5">
                <h3 className="text-[12px] font-semibold uppercase text-muted">{t('admin.dlq.payload')}</h3>
                <p className="text-[11px] text-muted">{t('admin.dlq.redactedNote')}</p>
                <JsonBlock value={detail.payload} />
              </section>
              <section className="space-y-1.5">
                <h3 className="text-[12px] font-semibold uppercase text-muted">{t('admin.dlq.headers')}</h3>
                <JsonBlock value={detail.headers} />
              </section>
            </>
          )}
        </div>
        {detail && detail.replayable && (
          <div className="flex shrink-0 justify-end gap-2 border-t border-border p-4">
            {detail.status !== 'discarded' && (
              <Button variant="secondary" disabled={busy} onClick={() => setDiscardOpen(true)}>
                {t('admin.dlq.discard')}
              </Button>
            )}
            <Button loading={busy} onClick={() => void replay()}>
              {t('admin.dlq.replay')}
            </Button>
          </div>
        )}
      </RightDrawerContent>

      <Dialog open={discardOpen} onOpenChange={setDiscardOpen}>
        <DialogContent title={t('admin.dlq.discardTitle')} description={t('admin.dlq.discardBody')}>
          <label htmlFor="dlq-discard-note" className="mb-1 block text-[12px] font-medium text-muted">
            {t('admin.dlq.noteLabel')}
          </label>
          <Textarea
            id="dlq-discard-note"
            value={note}
            onChange={(e) => setNote(e.target.value)}
            placeholder={t('admin.dlq.notePlaceholder')}
            className="min-h-24 w-full"
          />
          <div className="mt-4 flex justify-end gap-2">
            <Button variant="ghost" onClick={() => setDiscardOpen(false)}>
              {t('admin.common.cancel')}
            </Button>
            <Button
              variant="destructive"
              loading={busy}
              disabled={note.trim().length < MIN_DISCARD_NOTE}
              onClick={() => void discard()}
            >
              {t('admin.dlq.discard')}
            </Button>
          </div>
        </DialogContent>
      </Dialog>
    </RightDrawer>
  );
}
