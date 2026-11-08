'use client';

import { useCallback, useEffect, useState } from 'react';
import { Card } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { EmptyState } from '@/components/ui/empty-state';
import { Input } from '@/components/ui/input';
import { Skeleton } from '@/components/ui/skeleton';
import { RightDrawer, RightDrawerContent } from '@/components/ui/right-drawer';
import { ErrorBanner, JsonBlock, PageHeader, enumLabel, formatDateTime } from '@/components/admin/admin-ui';
import { listAuditLogs } from '@/features/admin/api';
import type { AuditLogFilter, AuditLogItem } from '@/features/admin/types';
import { useI18n } from '@/lib/i18n';

const PAGE_SIZE = 50;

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
  const [filter, setFilter] = useState<AuditLogFilter>({ limit: PAGE_SIZE });
  const [items, setItems] = useState<AuditLogItem[]>([]);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [selected, setSelected] = useState<AuditLogItem | null>(null);

  // State is written only in promise callbacks, never synchronously in the
  // mount effect; callers flip `loading` before they trigger a reload.
  const load = useCallback(
    (cursor?: string) =>
      listAuditLogs({ ...filter, cursor })
        .then(
          (page) => {
            setItems((prev) => (cursor ? [...prev, ...page.items] : page.items));
            setNextCursor(page.nextCursor);
            setError(null);
          },
          (e: unknown) => setError(e instanceof Error ? e.message : t('admin.audit.loadError')),
        )
        .finally(() => setLoading(false)),
    [filter, t],
  );

  useEffect(() => {
    void load();
  }, [load]);

  const reload = (cursor?: string) => {
    setLoading(true);
    void load(cursor);
  };
  const rangeInvalid = Boolean(form.from && form.to && form.from > form.to);

  return (
    <div>
      <PageHeader title={t('admin.audit.title')} subtitle={t('admin.audit.subtitle')} />
      <Card className="mb-4">
        <form
          className="grid grid-cols-1 gap-3 sm:grid-cols-5"
          onSubmit={(e) => {
            e.preventDefault();
            if (rangeInvalid) return;
            setLoading(true);
            setFilter({
              limit: PAGE_SIZE,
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

      {error && <ErrorBanner message={error} onRetry={() => reload()} />}

      {loading && items.length === 0 ? (
        <Card className="space-y-3">{[1, 2, 3].map((i) => <Skeleton key={i} className="h-8 w-full" />)}</Card>
      ) : items.length === 0 && !error ? (
        <EmptyState title={t('admin.audit.empty')} />
      ) : (
        <Card className="overflow-x-auto p-0">
          <table className="w-full min-w-[640px] text-left text-[13px]">
            <thead className="border-b border-border text-[11px] uppercase text-muted">
              <tr>
                <th className="px-3 py-2">{t('admin.audit.time')}</th>
                <th className="px-3 py-2">{t('admin.audit.actor')}</th>
                <th className="px-3 py-2">{t('admin.audit.action')}</th>
                <th className="px-3 py-2">{t('admin.audit.entity')}</th>
              </tr>
            </thead>
            <tbody>
              {items.map((item) => (
                <tr key={item.id} className="cursor-pointer border-b border-border/60 last:border-b-0 hover:bg-surface-raised"
                  onClick={() => setSelected(item)}>
                  <td className="whitespace-nowrap px-3 py-2">{formatDateTime(item.createdAt, locale)}</td>
                  <td className="px-3 py-2">{item.actorEmail ?? t('admin.audit.system')}</td>
                  <td className="px-3 py-2" title={item.action}>{enumLabel(t, 'admin.audit.actionLabel', item.action)}</td>
                  <td className="px-3 py-2 text-muted" title={item.entityType}>{enumLabel(t, 'admin.audit.entityLabel', item.entityType)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </Card>
      )}

      {nextCursor && (
        <div className="mt-3 flex justify-center">
          <Button size="sm" variant="secondary" loading={loading} onClick={() => reload(nextCursor)}>
            {t('admin.common.loadMore')}
          </Button>
        </div>
      )}

      <RightDrawer open={Boolean(selected)} onOpenChange={(open) => !open && setSelected(null)}>
        <RightDrawerContent
          title={t('admin.audit.detail')}
          description={selected ? enumLabel(t, 'admin.audit.actionLabel', selected.action) : undefined}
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
                  {enumLabel(t, 'admin.audit.actionLabel', selected.action)}{' '}
                  <code className="font-mono text-[11px] text-muted">{selected.action}</code>
                </dd>
                <dt className="text-muted">{t('admin.audit.entity')}</dt>
                <dd className="break-all">{enumLabel(t, 'admin.audit.entityLabel', selected.entityType)}{selected.entityId ? ` · ${selected.entityId}` : ''}</dd>
              </dl>
              <JsonBlock value={selected.payload} />
            </div>
          )}
        </RightDrawerContent>
      </RightDrawer>
    </div>
  );
}
