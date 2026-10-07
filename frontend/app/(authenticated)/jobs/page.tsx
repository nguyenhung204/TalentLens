'use client';

import { useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import type { ColumnDef } from '@tanstack/react-table';
import { AnimatePresence, motion } from 'motion/react';
import { Briefcase } from '@phosphor-icons/react';
import { useI18n } from '@/lib/i18n';
import { useOrgStore } from '@/stores/org-store';
import { refreshSession } from '@/lib/api-client';
import { useAuthStore } from '@/stores/auth-store';
import { RowActionsMenu } from '@/components/row-actions-menu';
import { showToast } from '@/components/toast-stack';
import { confirmModal } from '@/components/confirm-dialog';
import { DataTable } from '@/components/data-table';
import { Button } from '@/components/ui/button';
import { Badge, type BadgeVariant } from '@/components/ui/badge';
import { Skeleton } from '@/components/ui/skeleton';
import { EmptyState } from '@/components/ui/empty-state';
import { Card } from '@/components/ui/card';
import {
  useCampaignsQuery,
  useDeleteCampaignMutation,
  type Campaign,
} from '@/hooks/queries/use-campaigns';

function statusBadgeVariant(status: string): BadgeVariant {
  switch (status) {
    case 'published':
    case 'active':
      return 'success';
    case 'draft':
      return 'neutral';
    case 'expired':
    case 'closed':
      return 'destructive';
    default:
      return 'neutral';
  }
}

export default function CampaignsPage() {
  const { t } = useI18n();
  const { orgs, currentOrgId, fetchOrgs, createOrg, setCurrentOrgId } =
    useOrgStore();
  const restoreSession = useAuthStore((s) => s.restoreSession);
  const [orgsLoading, setOrgsLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [showCreateOrg, setShowCreateOrg] = useState(false);
  const [orgName, setOrgName] = useState('');
  const [orgSlug, setOrgSlug] = useState('');

  const campaignsQuery = useCampaignsQuery(currentOrgId);
  const deleteCampaign = useDeleteCampaignMutation(currentOrgId);
  const campaigns = campaignsQuery.data?.items ?? [];
  const loading = orgsLoading || (Boolean(currentOrgId) && campaignsQuery.isPending);
  const listError = campaignsQuery.error
    ? (campaignsQuery.error as Error).message
    : null;

  useEffect(() => {
    fetchOrgs().finally(() => setOrgsLoading(false));
  }, [fetchOrgs]);

  async function handleDeleteCampaign(campaign: Campaign) {
    const ok = await confirmModal({
      title: t('campaigns.deleteConfirm'),
      description: t('common.deletePrompt'),
      confirmText: t('common.delete'),
      cancelText: t('common.cancel'),
      variant: 'destructive',
    });
    if (!ok) return;
    try {
      await deleteCampaign.mutateAsync(campaign.id);
      showToast(t('common.saved'), 'success');
    } catch (err) {
      showToast(
        err instanceof Error ? err.message : 'Failed to delete campaign',
        'error',
      );
    }
  }

  async function handleCreateOrg(e: React.FormEvent) {
    e.preventDefault();
    try {
      await createOrg(orgName, orgSlug);
      if (await refreshSession()) {
        await restoreSession();
      }
      setShowCreateOrg(false);
      setOrgName('');
      setOrgSlug('');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed');
    }
  }

  const columns = useMemo<ColumnDef<Campaign, unknown>[]>(
    () => [
      {
        accessorKey: 'title',
        header: 'Title',
        cell: ({ row }) => (
          <Link
            href={`/jobs/${row.original.id}`}
            className="font-medium text-foreground hover:text-accent transition-colors"
          >
            {row.original.title}
          </Link>
        ),
      },
      {
        accessorKey: 'status',
        header: t('campaigns.status'),
        cell: ({ row }) => (
          <Badge variant={statusBadgeVariant(row.original.status)} className="capitalize">
            {row.original.status}
          </Badge>
        ),
      },
      {
        accessorKey: 'expires_at',
        header: t('campaigns.expires'),
        cell: ({ row }) => (
          <span className="text-[13px] tabular-nums text-muted">
            {row.original.expires_at
              ? new Date(row.original.expires_at).toLocaleDateString()
              : '-'}
          </span>
        ),
      },
      {
        accessorKey: 'language_preference',
        header: 'Lang',
        cell: ({ row }) => (
          <span className="font-mono text-[11px] uppercase text-muted">
            {row.original.language_preference}
          </span>
        ),
      },
      {
        id: 'actions',
        header: () => <span className="sr-only">Actions</span>,
        enableSorting: false,
        cell: ({ row }) => {
          const busy =
            deleteCampaign.isPending &&
            deleteCampaign.variables === row.original.id;
          return (
            <div className="flex justify-end">
              <RowActionsMenu
                ariaLabel={t('common.moreActions')}
                actions={[
                  {
                    label: busy ? t('common.deleting') : t('campaigns.delete'),
                    destructive: true,
                    disabled: busy,
                    onSelect: () => void handleDeleteCampaign(row.original),
                  },
                ]}
              />
            </div>
          );
        },
      },
    ],
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [t, deleteCampaign.isPending, deleteCampaign.variables],
  );

  return (
    <div className="space-y-8">
      {/* Page header */}
      <div className="flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between">
        <div className="min-w-0">
          <h1 className="text-[20px] font-semibold tracking-tight text-foreground">
            {t('campaigns.title')}
          </h1>
          <p className="mt-1 text-[13px] text-muted">
            Import CVs, set questions, export invite links for candidates.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {orgs.length > 0 && (
            <select
              className="field-control w-auto min-w-[10rem] max-w-full"
              value={currentOrgId ?? ''}
              onChange={(e) => setCurrentOrgId(e.target.value)}
            >
              {orgs.map((o) => (
                <option key={o.id} value={o.id}>
                  {o.name}
                </option>
              ))}
            </select>
          )}
          <Button variant="secondary" onClick={() => setShowCreateOrg((v) => !v)}>
            {t('organization.create')}
          </Button>
          {currentOrgId && (
            <Button asChild>
              <Link href="/jobs/new">{t('campaigns.create')}</Link>
            </Button>
          )}
        </div>
      </div>

      {/* Create org form — animated */}
      <AnimatePresence initial={false}>
        {showCreateOrg && (
          <motion.div
            key="create-org-form"
            initial={{ height: 0, opacity: 0 }}
            animate={{ height: 'auto', opacity: 1 }}
            exit={{ height: 0, opacity: 0 }}
            transition={{ duration: 0.2, ease: 'easeInOut' }}
            className="overflow-hidden"
          >
            <Card>
              <form onSubmit={(e) => void handleCreateOrg(e)}>
                <h2 className="text-[12px] font-medium uppercase tracking-widest text-muted mb-4">
                  {t('organization.create')}
                </h2>
                <div className="space-y-3">
                  {error && (
                    <p className="text-[13px] text-destructive">{error}</p>
                  )}
                  <input
                    className="field-control"
                    placeholder="Company name"
                    value={orgName}
                    onChange={(e) => {
                      setOrgName(e.target.value);
                      setOrgSlug(
                        e.target.value
                          .toLowerCase()
                          .replace(/[^a-z0-9]+/g, '-')
                          .replace(/^-|-$/g, ''),
                      );
                    }}
                    required
                  />
                  <input
                    className="field-control"
                    placeholder="slug"
                    value={orgSlug}
                    onChange={(e) => setOrgSlug(e.target.value)}
                    required
                  />
                  <div className="flex flex-wrap gap-2 pt-1">
                    <Button type="submit">Create</Button>
                    <Button type="button" variant="secondary" onClick={() => setShowCreateOrg(false)}>
                      Cancel
                    </Button>
                  </div>
                </div>
              </form>
            </Card>
          </motion.div>
        )}
      </AnimatePresence>

      {listError && (
        <p className="text-[13px] text-destructive">{listError}</p>
      )}

      {loading ? (
        <div className="space-y-2">
          <Skeleton className="h-10 w-full" />
          <Skeleton className="h-10 w-full" />
          <Skeleton className="h-10 w-full" />
        </div>
      ) : !currentOrgId ? (
        <EmptyState
          icon={<Briefcase size={28} />}
          title={t('campaigns.empty')}
        />
      ) : campaigns.length === 0 ? (
        <EmptyState
          icon={<Briefcase size={28} />}
          title={t('campaigns.empty')}
          action={
            <Button asChild>
              <Link href="/jobs/new">{t('campaigns.create')}</Link>
            </Button>
          }
        />
      ) : (
        <DataTable
          columns={columns}
          data={campaigns}
          searchPlaceholder="Search campaigns…"
          emptyMessage="No campaigns match your search."
        />
      )}
    </div>
  );
}
