'use client';

import { useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import type { ColumnDef } from '@tanstack/react-table';
import { useI18n } from '@/lib/i18n';
import { useOrgStore } from '@/stores/org-store';
import { getRefreshToken, setToken, setRefreshToken } from '@/lib/api-client';
import { useAuthStore } from '@/stores/auth-store';
import { RowActionsMenu } from '@/components/row-actions-menu';
import { showToast } from '@/components/toast-stack';
import { DataTable } from '@/components/data-table';
import {
  useCampaignsQuery,
  useDeleteCampaignMutation,
  type Campaign,
} from '@/hooks/queries/use-campaigns';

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
  const campaigns = campaignsQuery.data ?? [];
  const loading = orgsLoading || (Boolean(currentOrgId) && campaignsQuery.isPending);
  const listError = campaignsQuery.error
    ? (campaignsQuery.error as Error).message
    : null;

  useEffect(() => {
    fetchOrgs().finally(() => setOrgsLoading(false));
  }, [fetchOrgs]);

  async function handleDeleteCampaign(campaign: Campaign) {
    if (!window.confirm(t('campaigns.deleteConfirm'))) return;
    try {
      await deleteCampaign.mutateAsync(campaign.id);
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
      // Refresh JWT so recruiter role is present
      const rt = getRefreshToken();
      if (rt) {
        const refreshRes = await fetch(
          `${process.env.NEXT_PUBLIC_API_URL || 'http://localhost:3001'}/auth/refresh`,
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ refreshToken: rt }),
          },
        );
        if (refreshRes.ok) {
          const data = await refreshRes.json();
          setToken(data.accessToken);
          setRefreshToken(data.refreshToken);
          restoreSession();
        }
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
            href={`/campaigns/${row.original.id}`}
            className="font-medium text-accent hover:underline"
          >
            {row.original.title}
          </Link>
        ),
      },
      {
        accessorKey: 'status',
        header: t('campaigns.status'),
        cell: ({ row }) => (
          <span className="capitalize">{row.original.status}</span>
        ),
      },
      {
        accessorKey: 'expires_at',
        header: t('campaigns.expires'),
        cell: ({ row }) => (
          <span className="text-muted">
            {row.original.expires_at
              ? new Date(row.original.expires_at).toLocaleDateString()
              : '—'}
          </span>
        ),
      },
      {
        accessorKey: 'language_preference',
        header: 'Lang',
        cell: ({ row }) => (
          <span className="uppercase">{row.original.language_preference}</span>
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
    <div className="mx-auto max-w-5xl space-y-6">
      <div className="flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between">
        <div className="min-w-0">
          <h1 className="text-lg font-semibold text-foreground">
            {t('campaigns.title')}
          </h1>
          <p className="mt-1 text-sm text-muted">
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
          <button
            type="button"
            onClick={() => setShowCreateOrg(true)}
            className="btn btn-secondary"
          >
            {t('organization.create')}
          </button>
          {currentOrgId && (
            <Link href="/campaigns/new" className="btn btn-primary">
              {t('campaigns.create')}
            </Link>
          )}
        </div>
      </div>

      {showCreateOrg && (
        <form
          onSubmit={handleCreateOrg}
          className="rounded-lg border border-border bg-surface p-5 space-y-3"
        >
          <h2 className="text-sm font-medium">{t('organization.create')}</h2>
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
          <div className="flex flex-wrap gap-2">
            <button type="submit" className="btn btn-primary">
              Create
            </button>
            <button
              type="button"
              className="btn btn-secondary"
              onClick={() => setShowCreateOrg(false)}
            >
              Cancel
            </button>
          </div>
        </form>
      )}

      {(error || listError) && (
        <p className="text-sm text-destructive">{error || listError}</p>
      )}

      {loading ? (
        <div className="h-24 animate-pulse rounded-lg bg-foreground/5" />
      ) : !currentOrgId ? (
        <p className="text-sm text-muted">{t('campaigns.empty')}</p>
      ) : campaigns.length === 0 ? (
        <p className="text-sm text-muted">{t('campaigns.empty')}</p>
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
