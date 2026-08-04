'use client';

import { Suspense, useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import type { ColumnDef } from '@tanstack/react-table';
import { useI18n } from '@/lib/i18n';
import { useOrgStore } from '@/stores/org-store';
import { RowActionsMenu } from '@/components/row-actions-menu';
import { InviteLinkCell } from '@/components/invite-link-cell';
import { showToast } from '@/components/toast-stack';
import { DataTable } from '@/components/data-table';
import { useCampaignsQuery } from '@/hooks/queries/use-campaigns';
import {
  useAddCandidateMutation,
  useCandidatesQuery,
  useDeleteCandidateCvMutation,
  useGenerateInviteMutation,
  useRemoveCandidateMutation,
  useUploadCandidateCvMutation,
  type AggregatedCandidate,
} from '@/hooks/queries/use-candidates';

function statusBadgeClass(status: string): string {
  switch (status) {
    case 'completed':
      return 'bg-success/10 text-success border-success/20';
    case 'in_progress':
    case 'invited':
      return 'bg-warning/10 text-warning border-warning/20';
    case 'expired':
      return 'bg-destructive/10 text-destructive border-destructive/20';
    default:
      return 'bg-muted/10 text-muted border-border';
  }
}

function inviteUrlFor(
  origin: string,
  token: string | null | undefined,
): string | null {
  if (!token || !origin) return null;
  return `${origin}/i/${token}`;
}

export default function CandidatesPage() {
  return (
    <Suspense
      fallback={<div className="h-32 animate-pulse rounded-lg bg-foreground/5" />}
    >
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
  const error = candidatesQuery.error
    ? (candidatesQuery.error as Error).message
    : null;

  const [email, setEmail] = useState('');
  const [fullName, setFullName] = useState('');
  const [phone, setPhone] = useState('');
  const [addCampaignId, setAddCampaignId] = useState(campaignFilter);

  useEffect(() => {
    void fetchOrgs();
  }, [fetchOrgs]);

  useEffect(() => {
    setOrigin(window.location.origin);
  }, []);

  useEffect(() => {
    if (campaignFilter) setAddCampaignId(campaignFilter);
  }, [campaignFilter]);

  const filteredRows = useMemo(() => {
    if (!campaignFilter) return allRows;
    return allRows.filter((r) => r.campaign_id === campaignFilter);
  }, [allRows, campaignFilter]);

  const filterCampaign = campaigns.find((c) => c.id === campaignFilter);

  async function handleRemove(row: AggregatedCandidate) {
    if (!window.confirm(t('campaigns.removeCandidateConfirm'))) return;
    try {
      await removeCandidate.mutateAsync(row);
    } catch (err) {
      showToast(
        err instanceof Error ? err.message : 'Failed to remove candidate',
        'error',
      );
    }
  }

  async function handleAdd(e: React.FormEvent) {
    e.preventDefault();
    if (!addCampaignId) {
      showToast(t('candidates.pickCampaign'), 'warning');
      return;
    }
    try {
      await addCandidate.mutateAsync({
        campaignId: addCampaignId,
        email,
        full_name: fullName,
        phone: phone || undefined,
      });
      setEmail('');
      setFullName('');
      setPhone('');
      showToast(t('candidates.added'), 'success');
    } catch (err) {
      showToast(
        err instanceof Error ? err.message : 'Failed to add candidate',
        'error',
      );
    }
  }

  async function handleGenerateInvite(row: AggregatedCandidate) {
    try {
      await generateInvite.mutateAsync({
        campaignId: row.campaign_id,
        candidateId: row.candidate_id,
        expiresAt: row.campaign_expires_at,
      });
    } catch (err) {
      showToast(
        err instanceof Error ? err.message : 'Failed to generate invite',
        'error',
      );
    }
  }

  async function handleUploadCv(row: AggregatedCandidate, file: File) {
    try {
      await uploadCv.mutateAsync({
        campaignId: row.campaign_id,
        candidateId: row.candidate_id,
        file,
      });
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'CV upload failed', 'error');
    }
  }

  async function handleDeleteCv(row: AggregatedCandidate) {
    if (!window.confirm(`Delete ${row.cv_filename ?? 'this CV'}?`)) return;
    try {
      await deleteCv.mutateAsync(row);
    } catch (err) {
      showToast(
        err instanceof Error ? err.message : 'Failed to delete CV',
        'error',
      );
    }
  }

  const columns = useMemo<ColumnDef<AggregatedCandidate, unknown>[]>(
    () => [
      {
        accessorKey: 'full_name',
        header: t('candidates.colCandidate'),
        cell: ({ row }) => (
          <div className="min-w-[10rem]">
            <div className="font-medium text-foreground">
              {row.original.full_name}
            </div>
            <div className="text-xs text-muted">{row.original.email}</div>
            {row.original.phone ? (
              <div className="text-xs text-muted">{row.original.phone}</div>
            ) : null}
          </div>
        ),
      },
      {
        accessorKey: 'campaign_title',
        header: t('candidates.colCampaign'),
        cell: ({ row }) => (
          <Link
            href={`/campaigns/${row.original.campaign_id}`}
            className="text-sm font-medium text-accent hover:underline"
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
          <span
            className={`rounded-full border px-2 py-0.5 text-xs font-medium capitalize ${statusBadgeClass(row.original.status)}`}
          >
            {row.original.status.replace('_', ' ')}
          </span>
        ),
      },
      {
        id: 'cv',
        header: t('candidates.colCv'),
        enableSorting: false,
        cell: ({ row }) => {
          const c = row.original;
          const uploading =
            uploadCv.isPending &&
            uploadCv.variables?.candidateId === c.candidate_id;
          const deleting =
            deleteCv.isPending && deleteCv.variables?.key === c.key;
          if (c.cv_document_id) {
            return (
              <div className="flex min-w-0 max-w-[11rem] items-center gap-1">
                <Link
                  href={`/cv/${c.cv_document_id}/analysis`}
                  className="min-w-0 truncate text-xs text-accent hover:underline"
                  title={c.cv_filename ?? 'CV.pdf'}
                  onClick={(e) => e.stopPropagation()}
                >
                  {c.cv_filename ?? 'CV.pdf'}
                </Link>
                <RowActionsMenu
                  ariaLabel={t('common.moreActions')}
                  actions={[
                    {
                      label: deleting
                        ? t('common.deleting')
                        : t('common.delete'),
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
            return (
              <span className="text-xs text-muted">{t('campaigns.cvUploading')}</span>
            );
          }
          return (
            <label
              className="cursor-pointer text-xs text-accent hover:underline"
              onClick={(e) => e.stopPropagation()}
            >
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
          if (url) {
            return <InviteLinkCell url={url} copyKey={c.key} />;
          }
          if (c.campaign_status === 'published') {
            const busy =
              generateInvite.isPending &&
              generateInvite.variables?.candidateId === c.candidate_id;
            return (
              <button
                type="button"
                className="btn btn-secondary btn-sm"
                disabled={busy}
                onClick={(e) => {
                  e.stopPropagation();
                  void handleGenerateInvite(c);
                }}
              >
                {busy ? t('common.loading') : t('campaigns.generateInvite')}
              </button>
            );
          }
          return (
            <span className="text-xs text-muted">
              {t('candidates.publishFirst')}
            </span>
          );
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
              className="text-xs font-medium text-accent hover:underline"
              onClick={(e) => e.stopPropagation()}
            >
              {t('review.title')}
            </Link>
          ) : (
            <span className="text-xs text-muted">—</span>
          ),
      },
      {
        id: 'actions',
        header: () => <span className="sr-only">Actions</span>,
        enableSorting: false,
        cell: ({ row }) => {
          const busy =
            removeCandidate.isPending &&
            removeCandidate.variables?.key === row.original.key;
          return (
            <div className="flex justify-end">
              <RowActionsMenu
                ariaLabel={t('common.moreActions')}
                actions={[
                  {
                    label: busy
                      ? t('common.deleting')
                      : t('campaigns.removeCandidate'),
                    destructive: true,
                    disabled:
                      busy ||
                      row.original.status === 'in_progress' ||
                      row.original.invite_status === 'IN_PROGRESS',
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
    [
      t,
      origin,
      removeCandidate.isPending,
      removeCandidate.variables,
      generateInvite.isPending,
      generateInvite.variables,
      uploadCv.isPending,
      uploadCv.variables,
      deleteCv.isPending,
      deleteCv.variables,
    ],
  );

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-lg font-semibold text-foreground">
            {t('nav.candidates')}
          </h1>
          <p className="mt-1 text-sm text-muted">{t('candidates.subtitle')}</p>
          {filterCampaign ? (
            <p className="mt-2 text-sm text-foreground">
              {t('candidates.filteredBy')}{' '}
              <Link
                href={`/campaigns/${filterCampaign.id}`}
                className="font-medium text-accent hover:underline"
              >
                {filterCampaign.title}
              </Link>
              {' · '}
              <Link
                href="/candidates"
                className="text-muted hover:text-accent hover:underline"
              >
                {t('candidates.clearFilter')}
              </Link>
            </p>
          ) : null}
        </div>
      </div>

      <form
        onSubmit={(e) => void handleAdd(e)}
        className="rounded-lg border border-border bg-surface p-5"
      >
        <h2 className="text-sm font-medium uppercase tracking-wide text-muted">
          {t('campaigns.manualAdd')}
        </h2>
        <div className="mt-3 grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <select
            value={addCampaignId}
            onChange={(e) => setAddCampaignId(e.target.value)}
            required
            aria-label={t('candidates.colCampaign')}
            className="field-control"
          >
            <option value="">{t('candidates.pickCampaign')}</option>
            {campaigns.map((c) => (
              <option key={c.id} value={c.id}>
                {c.title}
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
        <button
          type="submit"
          disabled={addCandidate.isPending}
          className="btn btn-primary mt-3"
        >
          {addCandidate.isPending
            ? t('common.loading')
            : t('campaigns.addCandidate')}
        </button>
      </form>

      {error && (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      )}

      {loading ? (
        <div className="h-32 animate-pulse rounded-lg bg-foreground/5" />
      ) : filteredRows.length === 0 && allRows.length === 0 ? (
        <div className="rounded-lg border border-border bg-surface p-8 text-center">
          <p className="text-sm text-muted">{t('candidates.empty')}</p>
          <Link
            href="/campaigns"
            className="mt-3 inline-block rounded-md bg-accent px-3.5 py-2 text-sm font-medium text-white hover:bg-accent-hover transition-colors"
          >
            {t('campaigns.title')}
          </Link>
        </div>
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
