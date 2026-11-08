'use client';

import { useState } from 'react';
import type { ColumnDef } from '@tanstack/react-table';
import { Card } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { RightDrawer, RightDrawerContent } from '@/components/ui/right-drawer';
import { DataTable } from '@/components/data-table';
import { ErrorBanner, JsonBlock, PageHeader, formatDateTime } from '@/components/admin/admin-ui';
import { auditLabel } from '@/features/admin/audit-labels';
import type { AuditLogItem, AuditLogPageQuery } from '@/features/admin/types';
import { useAuditLogsPage } from '@/hooks/admin/use-audit-logs-page';
import { ApiRequestError } from '@/lib/api-client';
import { useI18n } from '@/lib/i18n';

const DEFAULT_PAGE_SIZE = 20;

type AuditFilter = Omit<AuditLogPageQuery, 'page' | 'pageSize'>;

/** Date input (yyyy-mm-dd, local) → ISO bound; `endOfDay` makes `to` inclusive. */
function dayToIso(day: string, endOfDay: boolean): string | undefined {
  if (!day) return undefined;
  const date = new Date(`${day}T00:00:00`);
  if (Number.isNaN(date.getTime())) return undefined;
  if (endOfDay) date.setDate(date.getDate() + 1);
  return date.toISOString();
}

export default function AdminAuditLogsPage() {
  const { t, locale } = useI18n();
  const [form, setForm] = useState({ actor: '', action: '', from: '', to: '' });
  const [filter, setFilter] = useState<AuditFilter>({});
  const [pageIndex, setPageIndex] = useState(0);
  const [pageSize, setPageSize] = useState(DEFAULT_PAGE_SIZE);
  const [selected, setSelected] = useState<AuditLogItem | null>(null);
  const { data, isLoading, isError, error, refetch } = useAuditLogsPage({
    ...filter,
    page: pageIndex + 1,
    pageSize,
  });
  const rangeInvalid = Boolean(form.from && form.to && form.from > form.to);
  // 400 here means the page is past the newest 10 000 rows (PAGE_TOO_DEEP).
  const tooDeep = error instanceof ApiRequestError && error.status === 400;
  // 503 = the count/page hit the 5 s statement timeout (QUERY_TIMEOUT).
  const timedOut = error instanceof ApiRequestError && error.status === 503;
  const auditError = tooDeep
    ? t('adminConsole.audit.tooDeep')
    : timedOut
      ? t('adminConsole.error.QUERY_TIMEOUT')
      : t('admin.audit.loadError');

  const columns: ColumnDef<AuditLogItem, unknown>[] = [
    {
      id: 'time',
      header: t('admin.audit.time'),
      cell: ({ row }) => <span className="whitespace-nowrap">{formatDateTime(row.original.createdAt, locale)}</span>,
    },
    {
      id: 'actor',
      header: t('admin.audit.actor'),
      cell: ({ row }) => row.original.actorEmail ?? t('admin.audit.system'),
    },
    {
      id: 'action',
      header: t('admin.audit.action'),
      cell: ({ row }) => (
        <span title={row.original.action}>{auditLabel(t, 'action', row.original.action)}</span>
      ),
    },
    {
      id: 'entity',
      header: t('admin.audit.entity'),
      cell: ({ row }) => (
        <span className="text-muted" title={row.original.entityType}>
          {auditLabel(t, 'entity', row.original.entityType)}
        </span>
      ),
    },
  ];

  return (
    <div>
      <PageHeader title={t('admin.audit.title')} subtitle={t('admin.audit.subtitle')} />
      <Card className="mb-4">
        <form
          className="grid grid-cols-1 gap-3 sm:grid-cols-5"
          onSubmit={(e) => {
            e.preventDefault();
            if (rangeInvalid) return;
            setPageIndex(0);
            setFilter({
              actor: form.actor.trim() || undefined,
              action: form.action.trim() || undefined,
              from: dayToIso(form.from, false),
              to: dayToIso(form.to, true),
            });
          }}
        >
          <div>
            <label htmlFor="audit-actor" className="mb-1 block text-[11px] font-medium uppercase text-muted">
              {t('admin.audit.actor')}
            </label>
            <Input id="audit-actor" value={form.actor} placeholder={t('admin.audit.actorPlaceholder')}
              onChange={(e) => setForm((f) => ({ ...f, actor: e.target.value }))} />
          </div>
          <div>
            <label htmlFor="audit-action" className="mb-1 block text-[11px] font-medium uppercase text-muted">
              {t('admin.audit.action')}
            </label>
            <Input id="audit-action" value={form.action} placeholder={t('admin.audit.actionPlaceholder')}
              onChange={(e) => setForm((f) => ({ ...f, action: e.target.value }))} />
          </div>
          <div>
            <label htmlFor="audit-from" className="mb-1 block text-[11px] font-medium uppercase text-muted">
              {t('admin.audit.from')}
            </label>
            <Input id="audit-from" type="date" value={form.from} max={form.to || undefined}
              aria-invalid={rangeInvalid || undefined}
              aria-describedby={rangeInvalid ? 'audit-range-error' : undefined}
              onChange={(e) => setForm((f) => ({ ...f, from: e.target.value }))} />
          </div>
          <div>
            <label htmlFor="audit-to" className="mb-1 block text-[11px] font-medium uppercase text-muted">
              {t('admin.audit.to')}
            </label>
            <Input id="audit-to" type="date" value={form.to} min={form.from || undefined}
              aria-invalid={rangeInvalid || undefined}
              aria-describedby={rangeInvalid ? 'audit-range-error' : undefined}
              onChange={(e) => setForm((f) => ({ ...f, to: e.target.value }))} />
          </div>
          <div className="flex items-end">
            <Button type="submit" className="w-full" disabled={rangeInvalid}>{t('admin.common.filter')}</Button>
          </div>
          {rangeInvalid && (
            <p id="audit-range-error" role="alert" className="text-[12px] text-destructive sm:col-span-5">
              {t('admin.common.rangeInvalid')}
            </p>
          )}
        </form>
      </Card>

      {isError && (
        <ErrorBanner
          message={auditError}
          onRetry={tooDeep || timedOut ? undefined : () => void refetch()}
        />
      )}

      {!(isError && !data) && (
        <DataTable
          columns={columns}
          data={data?.items ?? []}
          isLoading={isLoading}
          emptyMessage={isError ? auditError : t('admin.audit.empty')}
          onRowClick={setSelected}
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

      <RightDrawer open={Boolean(selected)} onOpenChange={(open) => !open && setSelected(null)}>
        <RightDrawerContent
          title={t('admin.audit.detail')}
          description={selected ? auditLabel(t, 'action', selected.action) : undefined}
        >
          {selected && (
            <div className="flex-1 space-y-3 overflow-y-auto p-5 text-[13px]">
              <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1.5">
                <dt className="text-muted">{t('admin.audit.time')}</dt>
                <dd>{formatDateTime(selected.createdAt, locale)}</dd>
                <dt className="text-muted">{t('admin.audit.actor')}</dt>
                <dd>{selected.actorEmail ?? t('admin.audit.system')}</dd>
                <dt className="text-muted">{t('admin.audit.action')}</dt>
                <dd className="break-all">
                  {auditLabel(t, 'action', selected.action)}{' '}
                  <code className="font-mono text-[11px] text-muted">{selected.action}</code>
                </dd>
                <dt className="text-muted">{t('admin.audit.entity')}</dt>
                <dd className="break-all">{auditLabel(t, 'entity', selected.entityType)}{selected.entityId ? ` · ${selected.entityId}` : ''}</dd>
              </dl>
              <JsonBlock value={selected.payload} />
            </div>
          )}
        </RightDrawerContent>
      </RightDrawer>
    </div>
  );
}
