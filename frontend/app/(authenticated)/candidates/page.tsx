'use client';

import { Suspense, useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import type { ColumnDef } from '@tanstack/react-table';
import { CaretDown, CaretUp, Plus, UsersThree } from '@phosphor-icons/react';
import { AnimatePresence, motion } from 'motion/react';
import { useI18n } from '@/lib/i18n';
import { useOrgStore } from '@/stores/org-store';
import { RowActionsMenu } from '@/components/row-actions-menu';
import { InviteLinkCell } from '@/components/invite-link-cell';
import { showToast } from '@/components/toast-stack';
import { DataTable } from '@/components/data-table';
import { Button } from '@/components/ui/button';
import { Badge, type BadgeVariant } from '@/components/ui/badge';
import { Skeleton } from '@/components/ui/skeleton';
import { EmptyState } from '@/components/ui/empty-state';
import { useCampaignsQuery } from '@/hooks/queries/use-campaigns';
import {
  useAddCandidateMutation,
  useCandidatesQuery,
  useDeleteCandidateCvMutation,
  useGenerateInviteMutation,
  useRemoveCandidateMutation,
  useUploadCandidateCvMutation,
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
  const [origin, setOrigin] = useState('');

  const candidatesQuery = useCandidatesQuery(currentOrgId);
  const campaignsQuery = useCampaignsQuery(currentOrgId);
  const removeCandidate = useRemoveCandidateMutation(currentOrgId);
  const addCandidate = useAddCandidateMutation(currentOrgId);
  const generateInvite = useGenerateInviteMutation(currentOrgId);
  const uploadCv = useUploadCandidateCvMutation(currentOrgId);
  const deleteCv = useDeleteCandidateCvMutation(currentOrgId);

  const allRows = candidatesQuery.data ?? [];
  const campaigns = campaignsQuery.data ?? [];
  const loading = Boolean(currentOrgId) && candidatesQuery.isPending;
  const error = candidatesQuery.error ? (candidatesQuery.error as Error).message : null;

  const [email, setEmail] = useState('');
  const [fullName, setFullName] = useState('');
  const [phone, setPhone] = useState('');
  const [addCampaignId, setAddCampaignId] = useState(campaignFilter);
  const [showAddForm, setShowAddForm] = useState(false);

  useEffect(() => { void fetchOrgs(); }, [fetchOrgs]);
  useEffect(() => { setOrigin(window.location.origin); }, []);
  useEffect(() => { if (campaignFilter) setAddCampaignId(campaignFilter); }, [campaignFilter]);

  // Show add form by default when list is empty
  useEffect(() => {
    if (!loading && allRows.length === 0) setShowAddForm(true);
  }, [loading, allRows.length]);

  const filteredRows = useMemo(() => {
    if (!campaignFilter) return allRows;
    return allRows.filter((r) => r.campaign_id === campaignFilter);
  }, [allRows, campaignFilter]);

  const filterCampaign = campaigns.find((c) => c.id === campaignFilter);
  const selectedAddCampaign = campaigns.find((c) => c.id === addCampaignId);
  const selectedAddCampaignExpired = campaignHasExpired(
    selectedAddCampaign?.expires_at,
  );

  async function handleRemove(row: AggregatedCandidate) {
    if (!window.confirm(t('campaigns.removeCandidateConfirm'))) return;
    try {
      await removeCandidate.mutateAsync(row);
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

  async function handleGenerateInvite(row: AggregatedCandidate) {
    try {
      await generateInvite.mutateAsync({ campaignId: row.campaign_id, candidateId: row.candidate_id, expiresAt: row.campaign_expires_at });
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Failed to generate invite', 'error');
    }
  }

  async function handleUploadCv(row: AggregatedCandidate, file: File) {
    try {
      await uploadCv.mutateAsync({ campaignId: row.campaign_id, candidateId: row.candidate_id, file });
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'CV upload failed', 'error');
    }
  }

  async function handleDeleteCv(row: AggregatedCandidate) {
    if (!window.confirm(`Delete ${row.cv_filename ?? 'this CV'}?`)) return;
    try {
      await deleteCv.mutateAsync(row);
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Failed to delete CV', 'error');
    }
  }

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
            href={`/campaigns/${row.original.campaign_id}`}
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
        id: 'cv',
        header: t('candidates.colCv'),
        enableSorting: false,
        cell: ({ row }) => {
          const c = row.original;
          const uploading = uploadCv.isPending && uploadCv.variables?.candidateId === c.candidate_id;
          const deleting = deleteCv.isPending && deleteCv.variables?.key === c.key;
          if (c.cv_document_id) {
            return (
              <div className="flex min-w-0 max-w-[11rem] items-center gap-1">
                <Link
                  href={`/cv/${c.cv_document_id}/analysis`}
                  className="min-w-0 truncate text-[12px] text-accent hover:underline"
                  title={c.cv_filename ?? 'CV.pdf'}
                  onClick={(e) => e.stopPropagation()}
                >
                  {c.cv_filename ?? 'CV.pdf'}
                </Link>
                <RowActionsMenu
                  ariaLabel={t('common.moreActions')}
                  actions={[
                    {
                      label: deleting ? t('common.deleting') : t('common.delete'),
                      destructive: true,
                      disabled: deleting,
                      onSelect: () => void handleDeleteCv(c),
                    },
                  ]}
                />
              </div>
            );
          }
          if (uploading) {
            return <span className="text-[12px] text-muted">{t('campaigns.cvUploading')}</span>;
          }
          return (
            <label className="cursor-pointer text-[12px] text-accent hover:underline" onClick={(e) => e.stopPropagation()}>
              {t('campaigns.cvUpload')}
              <input
                type="file"
                accept="application/pdf,.pdf"
                className="sr-only"
                aria-label={`Upload CV for ${c.full_name}`}
                onChange={(e) => {
                  const file = e.target.files?.[0];
                  e.target.value = '';
                  if (file) void handleUploadCv(c, file);
                }}
              />
            </label>
          );
        },
      },
      {
        id: 'invite',
        header: t('candidates.colInvite'),
        enableSorting: false,
        cell: ({ row }) => {
          const c = row.original;
          const url = inviteUrlFor(origin, c.invite_token);
          if (url) return <InviteLinkCell url={url} copyKey={c.key} />;
          if (campaignHasExpired(c.campaign_expires_at)) {
            return <span className="text-[12px] text-destructive">{t('candidates.campaignExpired')}</span>;
          }
          if (c.campaign_status === 'published') {
            const busy = generateInvite.isPending && generateInvite.variables?.candidateId === c.candidate_id;
            return (
              <Button
                variant="secondary"
                size="sm"
                disabled={busy}
                loading={busy}
                onClick={(e) => { e.stopPropagation(); void handleGenerateInvite(c); }}
              >
                {t('campaigns.generateInvite')}
              </Button>
            );
          }
          return <span className="text-[12px] text-muted">{t('candidates.publishFirst')}</span>;
        },
      },
      {
        id: 'review',
        header: t('candidates.colReview'),
        enableSorting: false,
        cell: ({ row }) =>
          row.original.session_id ? (
            <Link
              href={`/campaigns/${row.original.campaign_id}/candidates/${row.original.candidate_id}/review`}
              className="text-[12px] font-medium text-accent hover:underline"
              onClick={(e) => e.stopPropagation()}
            >
              {t('review.title')}
            </Link>
          ) : (
            <span className="text-[12px] text-muted">-</span>
          ),
      },
      {
        id: 'actions',
        header: () => <span className="sr-only">Actions</span>,
        enableSorting: false,
        cell: ({ row }) => {
          const busy = removeCandidate.isPending && removeCandidate.variables?.key === row.original.key;
          return (
            <div className="flex justify-end">
              <RowActionsMenu
                ariaLabel={t('common.moreActions')}
                actions={[
                  {
                    label: busy ? t('common.deleting') : t('campaigns.removeCandidate'),
                    destructive: true,
                    disabled: busy || row.original.status === 'in_progress' || row.original.invite_status === 'IN_PROGRESS',
                    onSelect: () => void handleRemove(row.original),
                  },
                ]}
              />
            </div>
          );
        },
      },
    ],
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [t, origin, removeCandidate.isPending, removeCandidate.variables, generateInvite.isPending, generateInvite.variables, uploadCv.isPending, uploadCv.variables, deleteCv.isPending, deleteCv.variables],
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
              <Link href={`/campaigns/${filterCampaign.id}`} className="font-medium text-accent hover:underline">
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
              <Link href="/campaigns">{t('campaigns.title')}</Link>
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
