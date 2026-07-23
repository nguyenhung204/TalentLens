'use client';

import { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import { useParams } from 'next/navigation';
import { useI18n } from '@/lib/i18n';
import { apiFetch } from '@/lib/api-client';
import {
  CvProfileDetail,
  type CvStructuredPreview,
} from '@/components/cv-profile-preview';
import { ImportStatusBadge } from '@/components/import-status-badge';

interface ImportItem {
  id: string;
  original_filename: string | null;
  status: string;
  extracted_email: string | null;
  extracted_full_name: string | null;
  extracted_phone: string | null;
  extracted_skills: string[];
  structured_preview: CvStructuredPreview | null;
  cv_document_id: string | null;
}

interface Campaign {
  id: string;
  title: string;
}

export default function ImportCvProfilePage() {
  const { id, itemId } = useParams<{ id: string; itemId: string }>();
  const { t } = useI18n();
  const [campaign, setCampaign] = useState<Campaign | null>(null);
  const [item, setItem] = useState<ImportItem | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const [campaignRes, itemsRes] = await Promise.all([
        apiFetch(`/campaigns/${id}`),
        apiFetch(`/campaigns/${id}/cv-import/items`),
      ]);
      if (!campaignRes.ok) throw new Error('Failed to load campaign');
      if (!itemsRes.ok) throw new Error('Failed to load CV profile');
      const campaignData = await campaignRes.json();
      const items: ImportItem[] = await itemsRes.json();
      const found = items.find((row) => row.id === itemId) ?? null;
      setCampaign(campaignData);
      setItem(found);
      setError(found ? null : t('common.notFound'));
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Failed to load');
      setItem(null);
    } finally {
      setLoading(false);
    }
  }, [id, itemId, t]);

  useEffect(() => {
    void load();
  }, [load]);

  function importStatusLabel(status: string): string {
    switch (status) {
      case 'needs_review':
        return t('campaigns.importNeedsReview');
      case 'ready':
        return t('campaigns.importReady');
      case 'extracting':
        return t('campaigns.importExtracting');
      case 'duplicate':
        return t('campaigns.importDuplicate');
      case 'confirmed':
        return t('campaigns.importConfirmed');
      default:
        return status;
    }
  }

  if (loading) {
    return (
      <div className="mx-auto max-w-3xl space-y-4">
        <div className="h-10 animate-pulse rounded-lg bg-foreground/5" />
        <div className="h-64 animate-pulse rounded-lg bg-foreground/5" />
      </div>
    );
  }

  if (!item || !campaign) {
    return (
      <div className="mx-auto max-w-3xl">
        <p className="text-sm text-destructive">{error ?? t('common.notFound')}</p>
        <Link
          href={`/campaigns/${id}`}
          className="mt-2 inline-block text-sm text-accent hover:underline"
        >
          {t('common.back')}
        </Link>
      </div>
    );
  }

  return (
    <div className="mx-auto max-w-3xl space-y-6">
      <div>
        <Link
          href={`/campaigns/${id}`}
          className="text-xs text-muted hover:text-accent"
        >
          ← {campaign.title}
        </Link>
        <h1 className="mt-1 text-lg font-semibold text-foreground">
          {t('campaigns.profileDetail')}
        </h1>
        <p className="mt-1 text-sm text-muted">
          {item.original_filename ?? t('campaigns.viewProfile')}
        </p>
      </div>

      <div className="rounded-lg border border-border bg-surface p-5 space-y-4">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0 space-y-1">
            <p className="font-medium text-foreground">
              {item.extracted_full_name ?? '—'}
            </p>
            <p className="break-all text-sm text-muted">
              {item.extracted_email ?? '—'}
            </p>
            {item.extracted_phone && (
              <p className="text-sm text-muted">{item.extracted_phone}</p>
            )}
          </div>
          <ImportStatusBadge
            status={item.status}
            label={importStatusLabel(item.status)}
          />
        </div>

        {item.extracted_skills?.length > 0 && (
          <div>
            <p className="text-xs font-medium uppercase tracking-wide text-muted">
              Skills
            </p>
            <div className="mt-2 flex flex-wrap gap-1.5">
              {item.extracted_skills.map((skill) => (
                <span
                  key={skill}
                  className="rounded-full border border-border bg-surface-raised px-2.5 py-0.5 text-xs"
                >
                  {skill}
                </span>
              ))}
            </div>
          </div>
        )}
      </div>

      <div className="rounded-lg border border-border bg-surface p-5">
        <CvProfileDetail preview={item.structured_preview} />
      </div>

      {item.cv_document_id && (
        <Link
          href={`/cv/${item.cv_document_id}/analysis`}
          className="btn btn-primary"
        >
          {t('cvAnalysis.title')}
        </Link>
      )}
    </div>
  );
}
