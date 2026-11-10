'use client';

import { useCallback, useEffect, useState } from 'react';
import { MagnifyingGlass } from '@phosphor-icons/react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { EmptyState } from '@/components/ui/empty-state';
import { Input, Select } from '@/components/ui/input';
import { Skeleton } from '@/components/ui/skeleton';
import { confirmModal } from '@/components/confirm-dialog';
import { showToast } from '@/components/toast-stack';
import { ErrorBanner, PageHeader, formatDateTime } from '@/components/admin/admin-ui';
import { DeadLetterDrawer } from '@/components/admin/dead-letter-drawer';
import { listDeadLetters, replayDeadLetterBatch } from '@/features/admin/api';
import type { DeadLetterFilter, DeadLetterPage, DeadLetterStatus } from '@/features/admin/types';
import { useI18n } from '@/lib/i18n';

export const DLQ_PAGE_SIZE = 25;
export const MAX_BATCH_SELECTION = 100;

const STATUS_VARIANT: Record<DeadLetterStatus, 'warning' | 'success' | 'neutral'> = {
  open: 'warning',
  replayed: 'success',
  discarded: 'neutral',
};

/**
 * "Hàng đợi lỗi": filter/search/paginate, multi-select replay, detail drawer.
 * `initialOpenId` opens one dead letter's drawer (deep link `?id=`);
 * `onCloseDeepLink` is called when that drawer is closed, so the page can drop the id from the URL.
 */
export function DeadLettersView({
  initialOpenId = null,
  onCloseDeepLink,
}: { initialOpenId?: string | null; onCloseDeepLink?: () => void } = {}) {
  const { t, locale } = useI18n();
  const [filter, setFilter] = useState<DeadLetterFilter>({ status: 'open', offset: 0, limit: DLQ_PAGE_SIZE });
  const [search, setSearch] = useState('');
  /** The page together with the filter it answers, so `loading` is derived. */
  const [result, setResult] = useState<{ filter: DeadLetterFilter; page: DeadLetterPage } | null>(null);
  const [failedFilter, setFailedFilter] = useState<DeadLetterFilter | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [openId, setOpenId] = useState<string | null>(initialOpenId);
  // A new deep link (another ?id=) opens that drawer without remounting the list.
  const [seenInitialId, setSeenInitialId] = useState(initialOpenId);
  if (initialOpenId !== seenInitialId) {
    setSeenInitialId(initialOpenId);
    setOpenId(initialOpenId);
  }
  const [batchBusy, setBatchBusy] = useState(false);

  // State is written only in promise callbacks, never synchronously in the
  // mount effect; a fresh page also clears the selection.
  const load = useCallback(
    () =>
      listDeadLetters(filter).then(
        (next) => {
          setResult({ filter, page: next });
          setSelected(new Set());
          setError(null);
          setFailedFilter(null);
        },
        (e: unknown) => {
          setError(e instanceof Error ? e.message : t('admin.dlq.loadError'));
          setFailedFilter(filter);
        },
      ),
    [filter, t],
  );

  useEffect(() => {
    void load();
  }, [load]);

  const page = result?.page ?? null;
  const loading = result?.filter !== filter && failedFilter !== filter;
  const items = page?.items ?? [];
  const selectable = items.filter((i) => i.status !== 'discarded');
  const allSelected = selectable.length > 0 && selectable.every((i) => selected.has(i.id));

  function closeDrawer() {
    setOpenId(null);
    // Any drawer closed while the URL still carries ?id= clears it (a reload must not reopen the old one).
    if (openId !== null && initialOpenId !== null) onCloseDeepLink?.();
  }

  function toggle(id: string) {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else if (next.size < MAX_BATCH_SELECTION) next.add(id);
      return next;
    });
  }

  async function replaySelected() {
    const ids = [...selected];
    if (ids.length === 0) return;
    const ok = await confirmModal({
      title: t('admin.dlq.batchConfirmTitle', { count: ids.length }),
      description: t('admin.dlq.batchConfirmBody'),
      confirmText: t('admin.dlq.replay'),
      cancelText: t('admin.common.cancel'),
      variant: 'primary',
    });
    if (!ok) return;
    setBatchBusy(true);
    try {
      const { results } = await replayDeadLetterBatch(ids);
      const failed = results.filter((r) => !r.ok).length;
      showToast(
        failed
          ? t('admin.dlq.batchPartial', { ok: results.length - failed, failed })
          : t('admin.dlq.batchDone', { count: results.length }),
        failed ? 'warning' : 'success',
      );
      await load();
    } catch (e) {
      showToast(e instanceof Error ? e.message : t('admin.dlq.actionError'), 'error');
    } finally {
      setBatchBusy(false);
    }
  }

  const total = page?.total ?? 0;
  const offset = filter.offset ?? 0;

  return (
    <div>
      <PageHeader
        title={t('admin.dlq.title')}
        subtitle={t('admin.dlq.subtitle')}
        actions={
          <Button
            size="sm"
            disabled={selected.size === 0}
            loading={batchBusy}
            onClick={() => void replaySelected()}
          >
            {t('admin.dlq.replaySelected', { count: selected.size })}
          </Button>
        }
      />

      <Card className="mb-4">
        <form
          className="grid grid-cols-1 gap-3 sm:grid-cols-4"
          onSubmit={(e) => {
            e.preventDefault();
            setFilter((f) => ({ ...f, q: search.trim() || undefined, offset: 0 }));
          }}
        >
          <div className="sm:col-span-2">
            <label htmlFor="dlq-search" className="sr-only">{t('admin.dlq.search')}</label>
            <div className="flex gap-2">
              <Input
                id="dlq-search"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder={t('admin.dlq.searchPlaceholder')}
              />
              <Button type="submit" variant="secondary" aria-label={t('admin.dlq.search')}>
                <MagnifyingGlass size={14} aria-hidden="true" />
              </Button>
            </div>
          </div>
          <div>
            <label htmlFor="dlq-status" className="sr-only">{t('admin.dlq.status')}</label>
            <Select
              id="dlq-status"
              value={filter.status ?? 'open'}
              onChange={(e) =>
                setFilter((f) => ({ ...f, status: e.target.value as DeadLetterFilter['status'], offset: 0 }))
              }
            >
              <option value="open">{t('admin.dlq.status.open')}</option>
              <option value="replayed">{t('admin.dlq.status.replayed')}</option>
              <option value="discarded">{t('admin.dlq.status.discarded')}</option>
              <option value="all">{t('admin.dlq.status.all')}</option>
            </Select>
          </div>
          <div>
            <label htmlFor="dlq-topic" className="sr-only">{t('admin.dlq.topic')}</label>
            <Select
              id="dlq-topic"
              value={filter.topic ?? ''}
              onChange={(e) => setFilter((f) => ({ ...f, topic: e.target.value || undefined, offset: 0 }))}
            >
              <option value="">{t('admin.dlq.allTopics')}</option>
              {(page?.topics ?? []).map((topic) => (
                <option key={topic} value={topic}>{topic}</option>
              ))}
            </Select>
          </div>
        </form>
      </Card>

      {error && <ErrorBanner message={error} onRetry={() => void load()} />}

      {loading && !page ? (
        <Card className="space-y-3">
          {[1, 2, 3].map((i) => <Skeleton key={i} className="h-8 w-full" />)}
        </Card>
      ) : items.length === 0 && !error ? (
        <EmptyState title={t('admin.dlq.empty')} description={t('admin.dlq.emptyHint')} />
      ) : (
        <Card className="overflow-x-auto p-0">
          <table className="w-full min-w-[720px] text-left text-[13px]">
            <thead className="border-b border-border text-[11px] uppercase text-muted">
              <tr>
                <th className="w-10 px-3 py-2">
                  <input
                    type="checkbox"
                    aria-label={t('admin.dlq.selectAll')}
                    checked={allSelected}
                    onChange={() =>
                      setSelected(allSelected ? new Set() : new Set(selectable.slice(0, MAX_BATCH_SELECTION).map((i) => i.id)))
                    }
                  />
                </th>
                <th className="px-3 py-2">{t('admin.dlq.topic')}</th>
                <th className="px-3 py-2">{t('admin.dlq.reason')}</th>
                <th className="px-3 py-2 text-right">{t('admin.dlq.attempts')}</th>
                <th className="px-3 py-2">{t('admin.dlq.failedAt')}</th>
                <th className="px-3 py-2">{t('admin.dlq.status')}</th>
              </tr>
            </thead>
            <tbody>
              {items.map((item) => (
                <tr
                  key={item.id}
                  className="cursor-pointer border-b border-border/60 last:border-b-0 hover:bg-surface-raised"
                  onClick={() => setOpenId(item.id)}
                >
                  <td className="px-3 py-2" onClick={(e) => e.stopPropagation()}>
                    <input
                      type="checkbox"
                      aria-label={t('admin.dlq.select')}
                      disabled={item.status === 'discarded'}
                      checked={selected.has(item.id)}
                      onChange={() => toggle(item.id)}
                    />
                  </td>
                  <td className="px-3 py-2 font-mono text-[12px]">{item.topic}</td>
                  <td className="max-w-xs truncate px-3 py-2" title={item.errorMessage}>{item.errorMessage}</td>
                  <td className="px-3 py-2 text-right tabular-nums">{item.retryCount}</td>
                  <td className="whitespace-nowrap px-3 py-2">{formatDateTime(item.failedAt, locale)}</td>
                  <td className="px-3 py-2">
                    <Badge variant={STATUS_VARIANT[item.status]}>{t(`admin.dlq.status.${item.status}`)}</Badge>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </Card>
      )}

      {total > DLQ_PAGE_SIZE && (
        <div className="mt-3 flex items-center justify-between text-[12px] text-muted">
          <span>{t('admin.common.range', { from: offset + 1, to: Math.min(offset + DLQ_PAGE_SIZE, total), total })}</span>
          <div className="flex gap-2">
            <Button
              size="xs"
              variant="secondary"
              disabled={offset === 0}
              onClick={() => setFilter((f) => ({ ...f, offset: Math.max(0, offset - DLQ_PAGE_SIZE) }))}
            >
              {t('admin.common.prev')}
            </Button>
            <Button
              size="xs"
              variant="secondary"
              disabled={offset + DLQ_PAGE_SIZE >= total}
              onClick={() => setFilter((f) => ({ ...f, offset: offset + DLQ_PAGE_SIZE }))}
            >
              {t('admin.common.next')}
            </Button>
          </div>
        </div>
      )}

      <DeadLetterDrawer id={openId} onClose={closeDrawer} onChanged={() => void load()} />
    </div>
  );
}
