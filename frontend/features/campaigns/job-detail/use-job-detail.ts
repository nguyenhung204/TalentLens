'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import { useRouter } from 'next/navigation';
import { useQueryClient } from '@tanstack/react-query';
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
import { useOrgStore } from '@/stores/org-store';
import { useInvalidateOnCampaignUpdate } from '@/hooks/use-websocket';
import {
  confirmCampaignImportItem,
  createCampaignImportBatch,
  deleteCampaign,
  deleteCampaignImportItem,
  getAiQuestionProposalsStatus,
  getCampaign,
  getCampaignJd,
  updateCampaignJd,
  listCampaignImportItems,
  listCampaignQuestions,
  replaceCampaignQuestions,
  updateCampaignImportItem,
  uploadCampaignImportFile,
} from '@/features/campaigns/api';
import { listAllCampaignCandidates } from '@/features/candidates/api';
import { usePublishCampaignMutation } from '@/features/campaigns/queries';
import { candidateKeys } from '@/features/candidates/api';
import type {
  CampaignDetail,
  CampaignImportItem,
  JobDescription,
} from '@/features/campaigns/types';
import { useJobQuestions } from './use-job-questions';
import { computeNextStep, toQuestionInputs, type NextStepAction } from './validators';

/**
 * State + actions of the campaign detail page: loading, publish/delete, JD
 * editing, CV import and question persistence. The page only wires the result
 * into section components.
 */
export function useJobDetail(id: string) {
  const router = useRouter();
  const { t } = useI18n();
  const queryClient = useQueryClient();
  const { currentOrgId } = useOrgStore();

  const [campaign, setCampaign] = useState<CampaignDetail | null>(null);
  const [jd, setJd] = useState<JobDescription | null>(null);
  const [candidateCount, setCandidateCount] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [importItems, setImportItems] = useState<CampaignImportItem[]>([]);
  const [batchId, setBatchId] = useState<string | null>(null);
  const [bulkUploading, setBulkUploading] = useState(false);
  const [editImportId, setEditImportId] = useState<string | null>(null);
  const [deletingImportId, setDeletingImportId] = useState<string | null>(null);
  const [editEmail, setEditEmail] = useState('');
  const [editName, setEditName] = useState('');
  const [editPhone, setEditPhone] = useState('');
  const [savingImportId, setSavingImportId] = useState<string | null>(null);
  const [deletingCampaign, setDeletingCampaign] = useState(false);
  const [sentInviteCount, setSentInviteCount] = useState(0);
  const [showJdEditor, setShowJdEditor] = useState(false);
  const [editJdText, setEditJdText] = useState('');
  const [savingJd, setSavingJd] = useState(false);
  const [jdViewMode, setJdViewMode] = useState<'markdown' | 'raw'>('markdown');
  const [renderedAt] = useState(() => Date.now());

  // Use currentOrgId from store - this is what the mutation needs for invalidation
  const organizationId = currentOrgId || null;

  const publishMutation = usePublishCampaignMutation(organizationId);

  const q = useJobQuestions({
    campaignId: id,
    languagePreference: campaign?.language_preference,
    loading,
  });
  const { applySavedQuestions, setProposeStatus } = q;

  const loadAll = useCallback(async (opts?: { forceQuestions?: boolean }) => {
    try {
      const [campaignData, candidateRows, imported, savedQuestions, jdData] =
        await Promise.all([
          getCampaign(id),
          listAllCampaignCandidates(id),
          // Import and question sections are independently recoverable. Keep
          // the workspace usable when one auxiliary endpoint is unavailable.
          listCampaignImportItems(id).catch(() => null),
          listCampaignQuestions(id).catch(() => null),
          getCampaignJd(id).catch(() => null),
        ]);
      setCampaign(campaignData);
      setJd(jdData);
      if (jdData) setEditJdText(jdData.description_text);
      setCandidateCount(candidateRows.length);
      setSentInviteCount(
        candidateRows.filter((c) => Boolean(c.invite_token)).length,
      );
      if (imported) setImportItems(imported);
      if (savedQuestions) applySavedQuestions(savedQuestions, opts?.forceQuestions);
      void getAiQuestionProposalsStatus(id)
        .then((st) => setProposeStatus(st.remaining_changes, st.max_changes))
        .catch(() => null);
      setError(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : t('common.error'));
    } finally {
      setLoading(false);
    }
  }, [id, t, applySavedQuestions, setProposeStatus]);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  // Listen to WebSocket updates and invalidate React Query cache
  useInvalidateOnCampaignUpdate(id);

  // While CVs are still extracting, poll ONLY the import list (with backoff,
  // paused in background tabs). The heavier campaign/candidate/question/JD
  // endpoints are refetched once when the last in-flight import settles.
  const importsInFlight = useMemo(
    () => hasInFlightCvImports(importItems),
    [importItems],
  );
  const pollImportStatus = useCallback(async () => {
    const items = await listCampaignImportItems(id);
    setImportItems(items);
    if (hasInFlightCvImports(items)) return true;
    void loadAll();
    return false;
  }, [id, loadAll]);
  useBackoffPoll({
    enabled:
      (campaign?.status === 'draft' || campaign?.status === 'published') &&
      importsInFlight,
    poll: pollImportStatus,
    initialMs: CV_IMPORT_POLL_INITIAL_MS,
    maxMs: CV_IMPORT_POLL_MAX_MS,
  });

  async function ensureBatch(): Promise<string> {
    if (batchId) return batchId;
    const batch = await createCampaignImportBatch(id);
    setBatchId(batch.id);
    return batch.id;
  }

  async function handleBulkUpload(files: FileList | File[]) {
    setBulkUploading(true);
    try {
      const list = Array.from(files);
      let pdfs = list.filter((f) => f.name.toLowerCase().endsWith('.pdf'));
      if (pdfs.length === 0) throw new Error(t('campaigns.onlyPdf'));
      if (pdfs.length > MAX_BULK_CV_FILES) {
        showToast(
          t('campaigns.bulkImportMaxFiles', { max: MAX_BULK_CV_FILES }),
          'warning',
        );
        pdfs = pdfs.slice(0, MAX_BULK_CV_FILES);
      }
      const currentBatchId = await ensureBatch();
      const failures: string[] = [];
      for (const file of pdfs) {
        try {
          await uploadCampaignImportFile({
            campaignId: id,
            batchId: currentBatchId,
            file,
          });
        } catch (error) {
          const message = error instanceof Error ? error.message : t('campaigns.uploadFailed');
          failures.push(`${file.name}: ${message}`);
        }
      }
      await loadAll();
      if (failures.length > 0) failures.forEach((f) => showToast(f, 'error'));
    } catch (err) {
      showToast(err instanceof Error ? err.message : t('campaigns.uploadFailed'), 'error');
    } finally {
      setBulkUploading(false);
    }
  }

  function startEdit(item: CampaignImportItem) {
    setEditImportId(item.id);
    setEditEmail(item.extracted_email ?? '');
    setEditName(item.extracted_full_name ?? '');
    setEditPhone(item.extracted_phone ?? '');
  }

  async function saveImportDraft(item: CampaignImportItem) {
    setSavingImportId(item.id);
    try {
      await updateCampaignImportItem(id, item.id, {
        email: editEmail,
        full_name: editName,
        phone: editPhone || undefined,
      });
      setEditImportId(null);
      showToast(t('common.saved'), 'success');
      await loadAll();
    } catch (err) {
      showToast(err instanceof Error ? err.message : t('common.saveFailed'), 'error');
    } finally {
      setSavingImportId(null);
    }
  }

  async function confirmImportItem(item: CampaignImportItem) {
    if (!item.extracted_email?.trim() || !item.extracted_full_name?.trim()) {
      startEdit(item);
      showToast(t('campaigns.importMissingContact'), 'warning');
      return;
    }
    try {
      await confirmCampaignImportItem(id, item);
    } catch (error) {
      showToast(error instanceof Error ? error.message : t('common.actionFailed'), 'error');
      return;
    }
    showToast(t('campaigns.importConfirmed'), 'success');
    await loadAll();
  }

  async function removeImportItem(item: CampaignImportItem) {
    const ok = await confirmModal({
      title: `${t('common.delete')} ${item.original_filename ?? 'CV'}`,
      description: t('common.deletePrompt'),
      confirmText: t('common.delete'),
      cancelText: t('common.cancel'),
      variant: 'destructive',
    });
    if (!ok) return;
    setDeletingImportId(item.id);
    try {
      await deleteCampaignImportItem(id, item.id);
      if (editImportId === item.id) setEditImportId(null);
      showToast(t('common.saved'), 'success');
      await loadAll();
    } catch (err) {
      showToast(err instanceof Error ? err.message : t('common.actionFailed'), 'error');
    } finally {
      setDeletingImportId(null);
    }
  }

  async function handlePublish() {
    try {
      await publishMutation.mutateAsync(id);
    } catch (error) {
      showToast(error instanceof Error ? error.message : t('campaigns.publishFailed'), 'error');
      return;
    }
    showToast(t('campaigns.publishedToast'), 'success');
    // The detail page keeps the campaign in local state, so reload it or the
    // status badge and Publish button stay stale until a manual refresh.
    await loadAll();
    // invalidateQueries is called in mutation's onSuccess
    void queryClient.invalidateQueries({
      queryKey: candidateKeys.list(organizationId || ''),
    });
  }

  async function handleSaveQuestions() {
    if (q.questions.length === 0) {
      showToast(t('campaigns.wizardNeedQuestion'), 'warning');
      return;
    }
    q.setSavingQuestions(true);
    try {
      await replaceCampaignQuestions(id, toQuestionInputs(q.questions));
      showToast(t('campaigns.questionsSaved'), 'success');
      await loadAll({ forceQuestions: true });
    } catch (err) {
      showToast(err instanceof Error ? err.message : t('common.saveFailed'), 'error');
    } finally {
      q.setSavingQuestions(false);
    }
  }

  async function closeQuestionEditor() {
    if (q.questionsDirty) {
      const ok = await confirmModal({
        title: t('common.discardTitle'),
        description: t('common.discardHint'),
        confirmText: t('common.discard'),
        cancelText: t('common.keepEditing'),
        variant: 'destructive',
      });
      if (!ok) return;
      void loadAll({ forceQuestions: true }).finally(() => q.setShowQuestionEditor(false));
      return;
    }
    q.setShowQuestionEditor(false);
  }

  function scrollToSection(sectionId: string) {
    document.getElementById(sectionId)?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }

  async function handleDeleteCampaign() {
    const ok = await confirmModal({
      title: t('campaigns.deleteConfirm'),
      description: t('common.deletePrompt'),
      confirmText: t('common.delete'),
      cancelText: t('common.cancel'),
      variant: 'destructive',
    });
    if (!ok) return;
    setDeletingCampaign(true);
    try {
      await deleteCampaign(id);
      showToast(t('common.saved'), 'success');
      router.push('/jobs');
    } catch (err) {
      showToast(err instanceof Error ? err.message : t('common.actionFailed'), 'error');
      setDeletingCampaign(false);
    }
  }

  async function handleSaveJd() {
    const text = editJdText.trim();
    if (!text) return;
    setSavingJd(true);
    try {
      await updateCampaignJd(id, { description_text: text });
      showToast(t('campaigns.jdSaved'), 'success');
      await loadAll();
      setShowJdEditor(false);
    } catch (err) {
      showToast(err instanceof Error ? err.message : t('common.saveFailed'), 'error');
    } finally {
      setSavingJd(false);
    }
  }

  function runNextStep(action: NextStepAction) {
    if (action === 'edit-questions') {
      q.setShowQuestionEditor(true);
      scrollToSection('questions');
    } else if (action === 'publish') {
      void handlePublish();
    } else {
      scrollToSection('cv-import');
    }
  }

  const campaignExpired = Boolean(
    campaign?.expires_at && new Date(campaign.expires_at).getTime() <= renderedAt,
  );
  const isEditable =
    !!campaign &&
    !campaignExpired &&
    (['draft', 'published'] as const).includes(
      campaign.status as 'draft' | 'published',
    );
  const unconfirmedImports = importItems.filter((i) => i.status !== 'confirmed').length;
  const nextStep = campaign
    ? computeNextStep({
        campaignId: id,
        isEditable,
        status: campaign.status,
        questionCount: q.questions.length,
        questionsDirty: q.questionsDirty,
        candidateCount,
        sentInviteCount,
        unconfirmedImports,
      })
    : null;

  return {
    campaign,
    jd,
    loading,
    error,
    candidateCount,
    sentInviteCount,
    campaignExpired,
    isEditable,
    nextStep,
    runNextStep,
    questions: q,
    handleSaveQuestions,
    closeQuestionEditor,
    handlePublish,
    handleDeleteCampaign,
    deletingCampaign,
    jdEditor: {
      showJdEditor,
      setShowJdEditor,
      editJdText,
      setEditJdText,
      savingJd,
      jdViewMode,
      setJdViewMode,
      handleSaveJd,
    },
    cvImport: {
      importItems,
      bulkUploading,
      editImportId,
      setEditImportId,
      deletingImportId,
      savingImportId,
      editEmail,
      setEditEmail,
      editName,
      setEditName,
      editPhone,
      setEditPhone,
      handleBulkUpload,
      startEdit,
      saveImportDraft,
      confirmImportItem,
      removeImportItem,
    },
  };
}

export type JobDetailState = ReturnType<typeof useJobDetail>;
