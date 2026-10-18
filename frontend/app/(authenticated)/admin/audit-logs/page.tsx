'use client';

import { useCallback, useEffect, useState } from 'react';
import { Card } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { EmptyState } from '@/components/ui/empty-state';
import { Input } from '@/components/ui/input';
import { Skeleton } from '@/components/ui/skeleton';
import { RightDrawer, RightDrawerContent } from '@/components/ui/right-drawer';
import { ErrorBanner, JsonBlock, PageHeader, formatDateTime } from '@/components/admin/admin-ui';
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

  const load = useCallback(
    async (cursor?: string) => {
      setLoading(true);
      setError(null);
      try {
        const page = await listAuditLogs({ ...filter, cursor });
        setItems((prev) => (cursor ? [...prev, ...page.items] : page.items));
        setNextCursor(page.nextCursor);
      } catch (e) {
        setError(e instanceof Error ? e.message : t('admin.audit.loadError'));
      } finally {
        setLoading(false);
      }
    },
    [filter, t],
  );

  useEffect(() => {
    void load();
  }, [load]);

  return (
    <div>
      <PageHeader title={t('admin.audit.title')} subtitle={t('admin.audit.subtitle')} />
      <Card className="mb-4">
        <form
          className="grid grid-cols-1 gap-3 sm:grid-cols-5"
          onSubmit={(e) => {
            e.preventDefault();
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
            <Input id="audit-from" type="date" value={form.from}
              onChange={(e) => setForm((f) => ({ ...f, from: e.target.value }))} />
          </div>
          <div>
            <label htmlFor="audit-to" className="mb-1 block text-[11px] font-medium uppercase text-muted">
              {t('admin.audit.to')}
            </label>
            <Input id="audit-to" type="date" value={form.to}
              onChange={(e) => setForm((f) => ({ ...f, to: e.target.value }))} />
          </div>
          <div className="flex items-end">
            <Button type="submit" className="w-full">{t('admin.common.filter')}</Button>
          </div>
        </form>
      </Card>

      {error && <ErrorBanner message={error} onRetry={() => void load()} />}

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
                  <td className="px-3 py-2 font-mono text-[12px]">{item.action}</td>
                  <td className="px-3 py-2 text-muted">{item.entityType}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </Card>
      )}

      {nextCursor && (
        <div className="mt-3 flex justify-center">
          <Button size="sm" variant="secondary" loading={loading} onClick={() => void load(nextCursor)}>
            {t('admin.common.loadMore')}
          </Button>
        </div>
      )}

      <RightDrawer open={Boolean(selected)} onOpenChange={(open) => !open && setSelected(null)}>
        <RightDrawerContent title={t('admin.audit.detail')} description={selected?.action}>
          {selected && (
            <div className="flex-1 space-y-3 overflow-y-auto p-5 text-[13px]">
              <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1.5">
                <dt className="text-muted">{t('admin.audit.time')}</dt>
                <dd>{formatDateTime(selected.createdAt, locale)}</dd>
                <dt className="text-muted">{t('admin.audit.actor')}</dt>
                <dd>{selected.actorEmail ?? t('admin.audit.system')}</dd>
                <dt className="text-muted">{t('admin.audit.entity')}</dt>
                <dd className="break-all">{selected.entityType}{selected.entityId ? ` · ${selected.entityId}` : ''}</dd>
              </dl>
              <JsonBlock value={selected.payload} />
            </div>
          )}
        </RightDrawerContent>
      </RightDrawer>
    </div>
  );
}
