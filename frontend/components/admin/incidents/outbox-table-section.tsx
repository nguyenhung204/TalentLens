'use client';

import { useEffect, useState } from 'react';
import type { ColumnDef } from '@tanstack/react-table';
import { DataTable } from '@/components/data-table';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { ErrorBanner, formatDateTime } from '@/components/admin/admin-ui';
import type { OutboxItem, OutboxListStatus } from '@/features/admin/outbox-api';
import { useOutboxList } from '@/hooks/admin/use-outbox';
import { cn } from '@/lib/cn';
import { adminErrorText } from '@/components/admin/people/admin-error-text';
import { useI18n } from '@/lib/i18n';
import { OutboxDrawer } from './outbox-drawer';
import { useConfirmedOutboxRetry } from './outbox-retry';

const STATUSES: OutboxListStatus[] = ['failed', 'pending'];
const SEARCH_DEBOUNCE_MS = 300;
const DEFAULT_PAGE_SIZE = 20;

/** Outbox rows by status (Failed / Pending), server-paged, with per-row retry. */
export function OutboxTableSection() {
  const { t, locale } = useI18n();
  const [status, setStatus] = useState<OutboxListStatus>('failed');
  const [topicInput, setTopicInput] = useState('');
  const [topic, setTopic] = useState('');
  const [pageIndex, setPageIndex] = useState(0);
  const [pageSize, setPageSize] = useState(DEFAULT_PAGE_SIZE);
  const [openId, setOpenId] = useState<string | null>(null);
  const { retry, pendingId } = useConfirmedOutboxRetry();
  const { data, isLoading, isError, error, refetch } = useOutboxList({
    status,
    topic: topic || undefined,
    page: pageIndex + 1,
    pageSize,
  });

  useEffect(() => {
    const next = topicInput.trim();
    if (next === topic) return;
    const timer = setTimeout(() => {
      setTopic(next);
      setPageIndex(0);
    }, SEARCH_DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [topicInput, topic]);

  const muted = (text: string) => <span className="whitespace-nowrap text-[12px] text-muted">{text}</span>;
  const columns: ColumnDef<OutboxItem, unknown>[] = [
    { id: 'createdAt', header: t('adminConsole.outbox.col.createdAt'), cell: ({ row }) => muted(formatDateTime(row.original.createdAt, locale)) },
    {
      id: 'topic',
      header: t('adminConsole.outbox.col.topic'),
      cell: ({ row: { original: o } }) => (
        <button type="button" className="text-left font-mono text-[12px] text-accent hover:underline" onClick={() => setOpenId(o.id)}>
          {o.topic}
        </button>
      ),
    },
    { id: 'eventType', header: t('adminConsole.outbox.col.eventType'), cell: ({ row }) => <span className="font-mono text-[12px]">{row.original.eventType}</span> },
    { id: 'retries', header: t('adminConsole.outbox.col.retries'), cell: ({ row }) => <span className="tabular-nums">{row.original.retryCount}</span> },
    {
      id: 'error',
      header: t('adminConsole.outbox.col.error'),
      cell: ({ row }) => <span className="line-clamp-2 max-w-md break-words text-[12px] text-destructive">{row.original.errorMessage ?? '-'}</span>,
    },
    {
      id: 'actions',
      header: '',
      cell: ({ row: { original: o } }) =>
        o.status === 'failed' ? (
          <Button size="xs" variant="secondary" loading={pendingId === o.id} onClick={() => void retry(o)}>
            {t('adminConsole.outbox.retry')}
          </Button>
        ) : null,
    },
  ];

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-3">
        <div role="tablist" aria-label={t('adminConsole.outbox.col.status')} className="inline-flex rounded-lg border border-border p-0.5">
          {STATUSES.map((s) => (
            <button
              key={s}
              type="button"
              role="tab"
              aria-selected={status === s}
              className={cn(
                'rounded-md px-3 py-1 text-[13px] transition-colors',
                status === s
                  ? 'bg-accent/10 font-medium text-foreground'
                  : 'text-muted hover:bg-surface-raised hover:text-foreground',
              )}
              onClick={() => {
                setStatus(s);
                setPageIndex(0);
              }}
            >
              {t(`adminConsole.outbox.status.${s}`)}
            </button>
          ))}
        </div>
        <Input
          type="search"
          aria-label={t('adminConsole.outbox.topicFilter')}
          placeholder={t('adminConsole.outbox.topicFilter')}
          className="w-72"
          value={topicInput}
          onChange={(e) => setTopicInput(e.target.value)}
        />
      </div>
      {isError && (
        <ErrorBanner message={adminErrorText(t, error, 'adminConsole.outbox.loadError')} onRetry={() => void refetch()} />
      )}
      {!(isError && !data) && (
        <DataTable
          columns={columns}
          data={data?.items ?? []}
          isLoading={isLoading}
          emptyMessage={isError ? adminErrorText(t, error, 'adminConsole.outbox.loadError') : t(`adminConsole.outbox.empty.${status}`)}
          manualPagination
          pageSize={pageSize}
          pageIndex={pageIndex}
          pageCount={Math.max(1, data?.totalPages ?? 1)}
          totalItems={data?.total ?? 0}
          onPageChange={setPageIndex}
          onPageSizeChange={(size) => {
            setPageSize(size);
            setPageIndex(0);
          }}
        />
      )}
      <OutboxDrawer id={openId} onClose={() => setOpenId(null)} />
    </div>
  );
}
