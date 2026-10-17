'use client';

import { Suspense, useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import type { ColumnDef } from '@tanstack/react-table';
import { CaretDown, CaretUp, Plus, UsersThree } from '@phosphor-icons/react';
import { AnimatePresence, motion } from 'motion/react';
import { useI18n } from '@/lib/i18n';
import { useOrgStore } from '@/stores/org-store';
import { showToast } from '@/components/toast-stack';
import { confirmModal } from '@/components/confirm-dialog';
import { DataTable } from '@/components/data-table';
import { Button } from '@/components/ui/button';
import { Badge, type BadgeVariant } from '@/components/ui/badge';
import { Skeleton } from '@/components/ui/skeleton';
import { EmptyState } from '@/components/ui/empty-state';
import { useCampaignsQuery } from '@/hooks/queries/use-campaigns';
import { CandidateRowActions } from '@/components/candidate-row-actions';
import {
  useAddCandidateMutation,
  useCandidatesQuery,
  useRemoveCandidateMutation,
} from '@/hooks/queries/use-candidates';
import type { AggregatedCandidate } from '@/features/candidates/types';

function statusBadgeVariant(status: string): BadgeVariant {
  switch (status) {
    case 'completed':
      return 'success';
    case 'in_progress':
    case 'invited':
      return 'warning';
    case 'expired':
      return 'destructive';
    default:
      return 'neutral';
  }
}

function inviteUrlFor(origin: string, token: string | null | undefined): string | null {
  if (!token || !origin) return null;
  return `${origin}/i/${token}`;
}

function campaignHasExpired(expiresAt: string | null | undefined): boolean {
  return Boolean(expiresAt && new Date(expiresAt).getTime() <= Date.now());
}

export default function CandidatesPage() {
  return (
    <Suspense fallback={<Skeleton className="h-32 w-full" />}>
      <CandidatesPageInner />
    </Suspense>
  );
}

function CandidatesPageInner() {
  const { t } = useI18n();
  const searchParams = useSearchParams();
  const campaignFilter = searchParams.get('campaign') ?? '';
  const { currentOrgId, fetchOrgs } = useOrgStore();

  const candidatesQuery = useCandidatesQuery(currentOrgId);
  const campaignsQuery = useCampaignsQuery(currentOrgId);
  const removeCandidate = useRemoveCandidateMutation(currentOrgId);
  const addCandidate = useAddCandidateMutation(currentOrgId);

  const candidatesData = candidatesQuery.data ?? [];
  const campaigns = campaignsQuery.data?.items ?? [];
  const loading = Boolean(currentOrgId) && candidatesQuery.isPending;
  const error = candidatesQuery.error ? (candidatesQuery.error as Error).message : null;

  const [email, setEmail] = useState('');
  const [fullName, setFullName] = useState('');
  const [phone, setPhone] = useState('');
  const [addCampaignId, setAddCampaignId] = useState(campaignFilter);
  const [showAddForm, setShowAddForm] = useState(false);
  const [origin, setOrigin] = useState('');

  const allRows = useMemo(
    () => candidatesData,
    [candidatesData],
  );

  const filteredRows = useMemo(() => {
    if (!campaignFilter) return allRows;
    return allRows.filter((r) => r.campaign_id === campaignFilter);
  }, [allRows, campaignFilter]);

  useEffect(() => { void fetchOrgs(); }, [fetchOrgs]);
  useEffect(() => { setOrigin(window.location.origin); }, []);
  useEffect(() => { if (campaignFilter) setAddCampaignId(campaignFilter); }, [campaignFilter]);

  const filterCampaign = campaigns.find((c) => c.id === campaignFilter);
  const selectedAddCampaign = campaigns.find((c) => c.id === addCampaignId);
  const selectedAddCampaignExpired = campaignHasExpired(
    selectedAddCampaign?.expires_at,
  );

  async function handleRemove(row: AggregatedCandidate) {
    const ok = await confirmModal({
      title: t('campaigns.removeCandidateConfirm'),
      description: t('campaigns.removeCandidateHint'),
      confirmText: t('common.delete'),
      cancelText: t('common.cancel'),
      variant: 'destructive',
    });
    if (!ok) return;
    try {
      await removeCandidate.mutateAsync(row);
      showToast(t('common.saved'), 'success');
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Failed to remove candidate', 'error');
    }
  }

  async function handleAdd(e: React.FormEvent) {
    e.preventDefault();
    if (!addCampaignId) { showToast(t('candidates.pickCampaign'), 'warning'); return; }
    if (selectedAddCampaignExpired) {
      showToast(t('candidates.campaignExpired'), 'warning');
      return;
    }
    try {
      await addCandidate.mutateAsync({ campaignId: addCampaignId, email, full_name: fullName, phone: phone || undefined });
      setEmail('');
      setFullName('');
      setPhone('');
      showToast(t('candidates.added'), 'success');
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Failed to add candidate', 'error');
    }
  }

  // RemoveInvite, UploadCv, DeleteCv, GenerateInvite handled by CandidateRowActions component.

  const columns = useMemo<ColumnDef<AggregatedCandidate, unknown>[]>(
    () => [
      {
        accessorKey: 'full_name',
        header: t('candidates.colCandidate'),
        cell: ({ row }) => (
          <div className="min-w-[10rem]">
            <div className="text-[13px] font-medium text-foreground">{row.original.full_name}</div>
            <div className="text-[12px] text-muted">{row.original.email}</div>
            {row.original.phone && <div className="text-[12px] text-muted">{row.original.phone}</div>}
          </div>
        ),
      },
      {
        accessorKey: 'campaign_title',
        header: t('candidates.colCampaign'),
        cell: ({ row }) => (
          <Link
            href={`/jobs/${row.original.campaign_id}`}
            className="text-[13px] font-medium text-accent hover:underline"
            onClick={(e) => e.stopPropagation()}
          >
            {row.original.campaign_title}
          </Link>
        ),
      },
      {
        accessorKey: 'status',
        header: t('candidates.colStatus'),
        cell: ({ row }) => (
          <Badge variant={statusBadgeVariant(row.original.status)} className="capitalize">
            {row.original.status.replace('_', ' ')}
          </Badge>
        ),
      },
      {
        id: 'actions',
        header: () => <span className="sr-only">{t('common.actions')}</span>,
        enableSorting: false,
        cell: ({ row }) => (
          <CandidateRowActions candidate={row.original} origin={origin} />
        ),
      },
    ],
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [t, origin],
  );

  return (
    <div className="space-y-8">
      {/* Page header */}
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-[20px] font-semibold tracking-tight text-foreground">
            {t('nav.candidates')}
          </h1>
          <p className="mt-1 text-[13px] text-muted">{t('candidates.subtitle')}</p>
          {filterCampaign && (
            <div className="mt-3 inline-flex items-center gap-2 rounded-md border border-border bg-surface-raised px-3 py-1.5 text-[13px]">
              <span className="text-muted">{t('candidates.filteredBy')}</span>
              <Link href={`/jobs/${filterCampaign.id}`} className="font-medium text-accent hover:underline">
                {filterCampaign.title}
              </Link>
              <span className="text-border-subtle">·</span>
              <Link href="/candidates" className="text-muted hover:text-accent hover:underline">
                {t('candidates.clearFilter')}
              </Link>
            </div>
          )}
        </div>
      </div>

      {/* Add candidate — collapsible */}
      <div className="rounded-lg border border-border bg-surface">
        <button
          type="button"
          onClick={() => setShowAddForm((v) => !v)}
          className="flex w-full items-center justify-between px-5 py-3.5 text-left"
        >
          <div className="flex items-center gap-2">
            <Plus size={14} className="text-muted" aria-hidden />
            <span className="text-[12px] font-medium uppercase tracking-widest text-muted">
              {t('campaigns.manualAdd')}
            </span>
          </div>
          {showAddForm ? (
            <CaretUp size={14} className="text-muted" aria-hidden />
          ) : (
            <CaretDown size={14} className="text-muted" aria-hidden />
          )}
        </button>

        <AnimatePresence initial={false}>
          {showAddForm && (
            <motion.div
              key="add-form"
              initial={{ height: 0, opacity: 0 }}
              animate={{ height: 'auto', opacity: 1 }}
              exit={{ height: 0, opacity: 0 }}
              transition={{ duration: 0.18, ease: 'easeInOut' }}
              className="overflow-hidden"
            >
              <form
                onSubmit={(e) => void handleAdd(e)}
                className="border-t border-border px-5 pb-5 pt-4"
              >
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
                  <select
                    value={addCampaignId}
                    onChange={(e) => setAddCampaignId(e.target.value)}
                    required
                    aria-label={t('candidates.colCampaign')}
                    className="field-control"
                  >
                    <option value="">{t('candidates.pickCampaign')}</option>
                    {campaigns.map((c) => (
                      <option
                        key={c.id}
                        value={c.id}
                        disabled={campaignHasExpired(c.expires_at)}
                      >
                        {c.title}{campaignHasExpired(c.expires_at) ? ` (${t('candidates.expired')})` : ''}
                      </option>
                    ))}
                  </select>
                  <input
                    type="email"
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                    required
                    placeholder="Email"
                    aria-label="Candidate email"
                    className="field-control"
                  />
                  <input
                    type="text"
                    value={fullName}
                    onChange={(e) => setFullName(e.target.value)}
                    required
                    placeholder="Full name"
                    aria-label="Candidate full name"
                    className="field-control"
                  />
                  <input
                    type="tel"
                    value={phone}
                    onChange={(e) => setPhone(e.target.value)}
                    placeholder="Phone (optional)"
                    aria-label="Candidate phone"
                    className="field-control"
                  />
                </div>
                <Button
                  type="submit"
                  disabled={addCandidate.isPending || selectedAddCampaignExpired}
                  loading={addCandidate.isPending}
                  className="mt-3"
                >
                  {t('campaigns.addCandidate')}
                </Button>
                {selectedAddCampaignExpired && (
                  <p className="mt-2 text-[12px] text-destructive">
                    {t('candidates.campaignExpired')}
                  </p>
                )}
              </form>
            </motion.div>
          )}
        </AnimatePresence>
      </div>

      {error && (
        <p role="alert" className="text-[13px] text-destructive">{error}</p>
      )}

      {loading ? (
        <div className="space-y-2">
          <Skeleton className="h-10 w-full" />
          <Skeleton className="h-10 w-full" />
          <Skeleton className="h-10 w-full" />
        </div>
      ) : filteredRows.length === 0 && allRows.length === 0 ? (
        <EmptyState
          icon={<UsersThree size={28} />}
          title={t('candidates.empty')}
          action={
            <Button asChild>
              <Link href="/jobs">{t('campaigns.title')}</Link>
            </Button>
          }
        />
      ) : (
        <DataTable
          columns={columns}
          data={filteredRows}
          searchPlaceholder={t('candidates.searchPlaceholder')}
          emptyMessage={t('candidates.noMatch')}
          pageSize={15}
        />
      )}
    </div>
  );
}
