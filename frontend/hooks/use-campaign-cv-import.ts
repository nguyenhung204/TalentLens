'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import { useI18n } from '@/lib/i18n';
import { showToast } from '@/components/toast-stack';
import { confirmModal } from '@/components/confirm-dialog';
import {
  CV_IMPORT_POLL_INITIAL_MS,
  CV_IMPORT_POLL_MAX_MS,
  MAX_BULK_CV_FILES,
  hasInFlightCvImports,
} from '@/lib/cv-import';
import { useBackoffPoll } from '@/lib/visibility-poll';
import {
  confirmCampaignImportItem,
  deleteCampaignImportItem,
  listCampaignImportItems,
  updateCampaignImportItem,
  uploadCampaignImportFile,
} from '@/features/campaigns/api';
import type { CampaignImportItem } from '@/features/campaigns/types';

export type { CampaignImportItem } from '@/features/campaigns/types';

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

  const loadImportItems = useCallback(
    async (id: string): Promise<CampaignImportItem[] | null> => {
      try {
        const items = await listCampaignImportItems(id);
        setImportItems(items);
        return items;
      } catch {
        // Polling is best-effort. Preserve the last successful list rather than
        // clearing the recruiter's in-progress review on a transient failure.
        return null;
      }
    },
    [],
  );

  useEffect(() => {
    if (!enabled || !campaignId) return;
    void loadImportItems(campaignId);
  }, [enabled, campaignId, loadImportItems]);

  // Poll only while something is still extracting; back off and pause in
  // background tabs. Uploads/edits reload explicitly, which re-enables this.
  const importsInFlight = useMemo(
    () => hasInFlightCvImports(importItems),
    [importItems],
  );
  const pollImportItems = useCallback(async () => {
    if (!campaignId) return false;
    const items = await loadImportItems(campaignId);
    return items ? hasInFlightCvImports(items) : true;
  }, [campaignId, loadImportItems]);
  useBackoffPoll({
    enabled: enabled && !!campaignId && importsInFlight,
    poll: pollImportItems,
    initialMs: CV_IMPORT_POLL_INITIAL_MS,
    maxMs: CV_IMPORT_POLL_MAX_MS,
  });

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
        try {
          await uploadCampaignImportFile({ campaignId, batchId, file });
        } catch (error) {
          const message = error instanceof Error ? error.message : 'Upload failed';
          failures.push(`${file.name}: ${message}`);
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
      await updateCampaignImportItem(campaignId, item.id, {
        email: editEmail,
        full_name: editName,
        phone: editPhone || undefined,
      });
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
    try {
      await confirmCampaignImportItem(campaignId, item);
    } catch (error) {
      showToast(error instanceof Error ? error.message : 'Failed to confirm', 'error');
      return;
    }
    showToast(t('campaigns.importConfirmed'), 'success');
    await loadImportItems(campaignId);
  }

  async function removeImportItem(item: CampaignImportItem) {
    if (!campaignId) return;
    const ok = await confirmModal({
      title: `${t('common.delete')} ${item.original_filename ?? 'CV'}`,
      description: t('common.deletePrompt'),
      confirmText: t('common.delete'),
      cancelText: t('common.cancel'),
      variant: 'destructive',
    });
    if (!ok) return;
    setDeletingItemId(item.id);
    try {
      await deleteCampaignImportItem(campaignId, item.id);
      showToast(t('common.saved'), 'success');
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
