'use client';

import { useCallback, useEffect, useState } from 'react';
import { apiFetch } from '@/lib/api-client';
import { useI18n } from '@/lib/i18n';
import type { CvStructuredPreview } from '@/components/cv-profile-preview';
import { showToast } from '@/components/toast-stack';
import { MAX_BULK_CV_FILES } from '@/lib/cv-import';

export interface CampaignImportItem {
  id: string;
  original_filename: string | null;
  status: string;
  extracted_email: string | null;
  extracted_full_name: string | null;
  extracted_phone: string | null;
  extracted_skills: string[];
  structured_preview: CvStructuredPreview | null;
}

interface UseCampaignCvImportOptions {
  campaignId: string | null;
  batchId: string | null;
  enabled: boolean;
}

export function useCampaignCvImport({
  campaignId,
  batchId,
  enabled,
}: UseCampaignCvImportOptions) {
  const { t } = useI18n();

  const [importItems, setImportItems] = useState<CampaignImportItem[]>([]);
  const [uploading, setUploading] = useState(false);
  const [editItem, setEditItem] = useState<CampaignImportItem | null>(null);
  const [deletingItemId, setDeletingItemId] = useState<string | null>(null);
  const [savingItemId, setSavingItemId] = useState<string | null>(null);
  const [editEmail, setEditEmail] = useState('');
  const [editName, setEditName] = useState('');
  const [editPhone, setEditPhone] = useState('');

  const loadImportItems = useCallback(async (id: string) => {
    const res = await apiFetch(`/campaigns/${id}/cv-import/items`);
    if (res.ok) setImportItems(await res.json());
  }, []);

  useEffect(() => {
    if (!enabled || !campaignId) return;
    void loadImportItems(campaignId);
    const timer = setInterval(() => void loadImportItems(campaignId), 4000);
    return () => clearInterval(timer);
  }, [enabled, campaignId, loadImportItems]);

  async function uploadFiles(files: FileList | File[]) {
    if (!campaignId) {
      showToast('Campaign not created yet', 'error');
      return;
    }
    if (!batchId) {
      showToast('Import batch missing — go back and save questions again', 'error');
      return;
    }
    setUploading(true);
    try {
      let pdfs = Array.from(files).filter((f) =>
        f.name.toLowerCase().endsWith('.pdf'),
      );
      if (pdfs.length === 0) {
        throw new Error('Only PDF files are supported');
      }
      if (pdfs.length > MAX_BULK_CV_FILES) {
        showToast(
          t('campaigns.bulkImportMaxFiles', { max: MAX_BULK_CV_FILES }),
          'warning',
        );
        pdfs = pdfs.slice(0, MAX_BULK_CV_FILES);
      }
      const failures: string[] = [];
      for (const file of pdfs) {
        const urlRes = await apiFetch(
          `/campaigns/${campaignId}/cv-import/batches/${batchId}/upload-url`,
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ filename: file.name, file_size: file.size }),
          },
        );
        if (!urlRes.ok) {
          const body = await urlRes.json().catch(() => ({}));
          failures.push(
            `${file.name}: ${body.message || `upload-url failed (${urlRes.status})`}`,
          );
          continue;
        }
        const { upload_url, file_id, import_item_id } = await urlRes.json();
        const putRes = await fetch(upload_url, {
          method: 'PUT',
          headers: { 'Content-Type': 'application/pdf' },
          body: file,
        });
        if (!putRes.ok) {
          failures.push(`${file.name}: MinIO upload failed (${putRes.status})`);
          continue;
        }
        const confirmRes = await apiFetch(
          `/campaigns/${campaignId}/cv-import/batches/${batchId}/confirm`,
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              import_item_id,
              file_id,
              file_size: file.size,
              original_filename: file.name,
            }),
          },
        );
        if (!confirmRes.ok) {
          const body = await confirmRes.json().catch(() => ({}));
          failures.push(
            `${file.name}: ${body.message || `confirm failed (${confirmRes.status})`}`,
          );
        }
      }
      await loadImportItems(campaignId);
      if (failures.length > 0) {
        failures.forEach((f) => showToast(f, 'error'));
      }
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Upload failed', 'error');
    } finally {
      setUploading(false);
    }
  }

  function startEdit(item: CampaignImportItem) {
    setEditItem(item);
    setEditEmail(item.extracted_email ?? '');
    setEditName(item.extracted_full_name ?? '');
    setEditPhone(item.extracted_phone ?? '');
  }

  function cancelEdit() {
    setEditItem(null);
  }

  async function saveImportDraft(item: CampaignImportItem) {
    if (!campaignId) return;
    setSavingItemId(item.id);
    try {
      const res = await apiFetch(
        `/campaigns/${campaignId}/cv-import/items/${item.id}`,
        {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            email: editEmail,
            full_name: editName,
            phone: editPhone || undefined,
          }),
        },
      );
      if (!res.ok) {
        const body = await res.json().catch(() => ({}));
        throw new Error(body.message || 'Failed to save changes');
      }
      setEditItem(null);
      showToast(t('common.saved'), 'success');
      await loadImportItems(campaignId);
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Failed to save changes', 'error');
    } finally {
      setSavingItemId(null);
    }
  }

  async function confirmImportItem(item: CampaignImportItem) {
    if (!campaignId) return;
    if (!item.extracted_email?.trim() || !item.extracted_full_name?.trim()) {
      startEdit(item);
      showToast(t('campaigns.importMissingContact'), 'warning');
      return;
    }
    const res = await apiFetch(
      `/campaigns/${campaignId}/cv-import/items/${item.id}/confirm`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          email: item.extracted_email,
          full_name: item.extracted_full_name,
          phone: item.extracted_phone || undefined,
        }),
      },
    );
    if (!res.ok) {
      const body = await res.json().catch(() => ({}));
      showToast(body.message || 'Failed to confirm', 'error');
      return;
    }
    showToast(t('campaigns.importConfirmed'), 'success');
    await loadImportItems(campaignId);
  }

  async function removeImportItem(item: CampaignImportItem) {
    if (!campaignId) return;
    if (!window.confirm(`${t('common.delete')} ${item.original_filename ?? 'CV'}?`)) return;
    setDeletingItemId(item.id);
    try {
      const res = await apiFetch(
        `/campaigns/${campaignId}/cv-import/items/${item.id}`,
        { method: 'DELETE' },
      );
      if (!res.ok) {
        const body = await res.json().catch(() => ({}));
        throw new Error(body.message || 'Failed to delete CV');
      }
      if (editItem?.id === item.id) setEditItem(null);
      await loadImportItems(campaignId);
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Failed to delete CV', 'error');
    } finally {
      setDeletingItemId(null);
    }
  }

  function importStatusLabel(status: string): string {
    switch (status) {
      case 'needs_review':
        return t('campaigns.importNeedsReview');
      case 'ready':
        return t('campaigns.importReady');
      case 'extracting':
        return t('campaigns.importExtracting');
      case 'analyzing':
        return t('campaigns.importAnalyzing');
      case 'duplicate':
        return t('campaigns.importDuplicate');
      case 'confirmed':
        return t('campaigns.importConfirmed');
      default:
        return status;
    }
  }

  return {
    importItems,
    uploading,
    editItem,
    deletingItemId,
    savingItemId,
    editEmail,
    setEditEmail,
    editName,
    setEditName,
    editPhone,
    setEditPhone,
    uploadFiles,
    startEdit,
    cancelEdit,
    saveImportDraft,
    confirmImportItem,
    removeImportItem,
    importStatusLabel,
  };
}
