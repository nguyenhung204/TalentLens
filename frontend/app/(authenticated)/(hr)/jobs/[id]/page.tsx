'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import { useParams, useRouter } from 'next/navigation';
import { useI18n } from '@/lib/i18n';
import { CvProfilePreview } from '@/components/cv-profile-preview';
import { RowActionsMenu } from '@/components/row-actions-menu';
import { ImportStatusBadge } from '@/components/import-status-badge';
import { showToast } from '@/components/toast-stack';
import { confirmModal } from '@/components/confirm-dialog';
import { QuestionBankBrowser } from '@/components/question-bank-browser';
import { ExpectedAnswerField } from '@/components/expected-answer-field';
import { AiProposedQuestionsPanel } from '@/components/ai-proposed-questions-panel';
import { MarkdownPreview } from '@/components/markdown-preview';
import { Code, Eye, PencilSimple } from '@phosphor-icons/react';
import type { QuestionBankItem } from '@/features/question-bank/types';
import { answerForLanguage } from '@/lib/expected-answer';
import {
  CV_IMPORT_POLL_INITIAL_MS,
  CV_IMPORT_POLL_MAX_MS,
  MAX_BULK_CV_FILES,
  hasInFlightCvImports,
} from '@/lib/cv-import';
import { useBackoffPoll } from '@/lib/visibility-poll';
import { Button } from '@/components/ui/button';
import { Badge, type BadgeVariant } from '@/components/ui/badge';
import { Skeleton } from '@/components/ui/skeleton';
import { MarkdownEditor } from '@/components/markdown-editor';
import { useOrgStore } from '@/stores/org-store';
import {
  AiProposedQuestion,
  confirmCampaignImportItem,
  createCampaignImportBatch,
  deleteCampaign,
  deleteCampaignImportItem,
  getAiQuestionProposals,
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
import { useQueryClient } from '@tanstack/react-query';
import { useInvalidateOnCampaignUpdate } from '@/hooks/use-websocket';
import type {
  CampaignDetail,
  CampaignImportItem,
  CampaignQuestionDraft,
  CampaignQuestionInput,
  JobDescription,
} from '@/features/campaigns/types';

function questionsFingerprint(rows: CampaignQuestionDraft[]): string {
  return JSON.stringify(
    rows.map((q, index) => ({
      question_bank_item_id: q.question_bank_item_id ?? null,
      question_text: q.question_text,
      expected_answer: q.expected_answer,
      language: q.language,
      source: q.source,
      sort_order: index,
    })),
  );
}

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

export default function CampaignDetailPage() {
  const { id } = useParams<{ id: string }>();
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
  const [questions, setQuestions] = useState<CampaignQuestionDraft[]>([]);
  const [questionsBaseline, setQuestionsBaseline] = useState('');
  const [savingQuestions, setSavingQuestions] = useState(false);
  const [newQuestionText, setNewQuestionText] = useState('');
  const [newExpectedAnswer, setNewExpectedAnswer] = useState('');
  const [aiProposals, setAiProposals] = useState<AiProposedQuestion[]>([]);
  const [loadingAiProposals, setLoadingAiProposals] = useState(false);
  const [remainingProposeChanges, setRemainingProposeChanges] = useState<number>(3);
  const [maxProposeChanges, setMaxProposeChanges] = useState<number>(3);
  const [sentInviteCount, setSentInviteCount] = useState(0);
  const [showQuestionEditor, setShowQuestionEditor] = useState(false);
  const [showJdEditor, setShowJdEditor] = useState(false);
  const [editJdText, setEditJdText] = useState('');
  const [savingJd, setSavingJd] = useState(false);
  const [jdViewMode, setJdViewMode] = useState<'markdown' | 'raw'>('markdown');
  const [renderedAt] = useState(() => Date.now());
  const fileInputRef = useRef<HTMLInputElement>(null);

  // Use currentOrgId from store - this is what the mutation needs for invalidation
  const organizationId = currentOrgId || null;

  const publishMutation = usePublishCampaignMutation(organizationId);

  const questionsDirty = useMemo(
    () =>
      questionsBaseline !== '' &&
      questionsFingerprint(questions) !== questionsBaseline,
    [questions, questionsBaseline],
  );
  const questionsDirtyRef = useRef(false);
  useEffect(() => {
    questionsDirtyRef.current = questionsDirty;
  }, [questionsDirty]);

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
      if (savedQuestions) {
        const mapped: CampaignQuestionDraft[] = savedQuestions.map((q, index) => ({
          id: q.id,
          question_bank_item_id: q.question_bank_item_id ?? null,
          question_text: q.question_text,
          expected_answer: q.expected_answer ?? '',
          language: (q.language === 'vi' ? 'vi' : 'en') as 'en' | 'vi',
          source: (q.source === 'cv_verify'
            ? 'cv_verify'
            : q.source === 'system'
              ? 'system'
              : 'hr') as 'hr' | 'system' | 'cv_verify',
          sort_order: q.sort_order ?? index,
        }));
        if (opts?.forceQuestions || !questionsDirtyRef.current) {
          setQuestions(mapped);
          setQuestionsBaseline(questionsFingerprint(mapped));
        }
      }
      void getAiQuestionProposalsStatus(id)
        .then((st) => {
          setRemainingProposeChanges(st.remaining_changes);
          setMaxProposeChanges(st.max_changes);
        })
        .catch(() => null);
      setError(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Failed to load');
    } finally {
      setLoading(false);
    }
  }, [id]);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  // Listen to WebSocket updates and invalidate React Query cache
  useInvalidateOnCampaignUpdate(id);

  useEffect(() => {
    if (!loading && questions.length === 0) setShowQuestionEditor(true);
  }, [loading, questions.length]);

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
      if (pdfs.length === 0) throw new Error('Only PDF files are supported');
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
          const message = error instanceof Error ? error.message : 'Upload failed';
          failures.push(`${file.name}: ${message}`);
        }
      }
      await loadAll();
      if (failures.length > 0) failures.forEach((f) => showToast(f, 'error'));
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Bulk upload failed', 'error');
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
      showToast(err instanceof Error ? err.message : 'Failed to save changes', 'error');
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
      showToast(error instanceof Error ? error.message : 'Failed to confirm import', 'error');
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
      showToast(err instanceof Error ? err.message : 'Failed to delete CV', 'error');
    } finally {
      setDeletingImportId(null);
    }
  }

  function importStatusLabel(status: string): string {
    switch (status) {
      case 'needs_review': return t('campaigns.importNeedsReview');
      case 'ready': return t('campaigns.importReady');
      case 'extracting': return t('campaigns.importExtracting');
      case 'duplicate': return t('campaigns.importDuplicate');
      case 'confirmed': return t('campaigns.importConfirmed');
      default: return status;
    }
  }

  async function handlePublish() {
    try {
      await publishMutation.mutateAsync(id);
    } catch (error) {
      showToast(error instanceof Error ? error.message : 'Failed to publish', 'error');
      return;
    }
    showToast('Campaign published. You can now generate invite links.', 'success');
    // invalidateQueries is called in mutation's onSuccess
    void queryClient.invalidateQueries({
      queryKey: candidateKeys.list(organizationId || ''),
    });
  }

  async function handleSaveQuestions() {
    if (questions.length === 0) {
      showToast(t('campaigns.wizardNeedQuestion'), 'warning');
      return;
    }
    setSavingQuestions(true);
    try {
      const payload: CampaignQuestionInput[] = questions.map((q, index) => ({
        question_bank_item_id: q.question_bank_item_id || undefined,
        question_text: q.question_text,
        expected_answer: q.expected_answer,
        language: q.language,
        source: q.source,
        sort_order: index,
      }));
      await replaceCampaignQuestions(id, payload);
      showToast(t('campaigns.questionsSaved'), 'success');
      await loadAll({ forceQuestions: true });
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Failed to save questions', 'error');
    } finally {
      setSavingQuestions(false);
    }
  }

  function closeQuestionEditor() {
    if (questionsDirty) {
      void loadAll({ forceQuestions: true }).finally(() => setShowQuestionEditor(false));
      return;
    }
    setShowQuestionEditor(false);
  }

  function addCustomQuestion() {
    const text = newQuestionText.trim();
    if (!text) return;
    setQuestions((prev) => [
      ...prev,
      {
        question_text: text,
        expected_answer: newExpectedAnswer.trim(),
        language: (campaign?.language_preference === 'vi' ? 'vi' : 'en') as 'en' | 'vi',
        source: 'hr',
        sort_order: prev.length,
      },
    ]);
    setNewQuestionText('');
    setNewExpectedAnswer('');
  }

  async function handleRequestAiProposals() {
    if (remainingProposeChanges <= 0) {
      showToast(t('campaigns.aiProposeLimitReached', { max: maxProposeChanges }), 'warning');
      return;
    }
    setLoadingAiProposals(true);
    try {
      const res = await getAiQuestionProposals(id);
      setAiProposals(res.questions);
      setRemainingProposeChanges(res.remaining_changes);
      setMaxProposeChanges(res.max_changes);
      showToast(t('campaigns.aiProposeSuccess'), 'success');
    } catch (err) {
      showToast(err instanceof Error ? err.message : t('campaigns.aiProposeError'), 'error');
    } finally {
      setLoadingAiProposals(false);
    }
  }

  function handleApplyAiProposedQuestion(q: AiProposedQuestion) {
    setNewQuestionText(q.question_text);
    setNewExpectedAnswer(q.expected_answer);
    showToast(t('campaigns.aiProposeApplied'), 'info');
  }

  function handleAddAiProposedQuestionDirectly(q: AiProposedQuestion) {
    const lang = (campaign?.language_preference === 'vi' ? 'vi' : 'en') as 'en' | 'vi';
    setQuestions((prev) => [
      ...prev,
      {
        question_text: q.question_text.trim(),
        expected_answer: q.expected_answer.trim(),
        language: lang,
        source: 'hr',
        sort_order: prev.length,
      },
    ]);
    showToast(t('campaigns.aiProposeAdded'), 'success');
  }

  function toggleBankItem(item: QuestionBankItem) {
    const language = (campaign?.language_preference === 'vi' ? 'vi' : 'en') as 'en' | 'vi';
    setQuestions((prev) => {
      const exists = prev.some((q) => q.question_bank_item_id === item.id);
      if (exists) {
        return prev
          .filter((q) => q.question_bank_item_id !== item.id)
          .map((q, i) => ({ ...q, sort_order: i }));
      }
      const text = language === 'vi' ? item.question_text_vi || item.question_text_en : item.question_text_en;
      const answer = answerForLanguage(language, item.expected_answer_en, item.expected_answer_vi);
      return [
        ...prev,
        {
          question_bank_item_id: item.id,
          question_text: text,
          expected_answer: answer,
          language,
          source: 'system' as const,
          sort_order: prev.length,
        },
      ];
    });
  }

  function removeQuestion(index: number) {
    setQuestions((prev) =>
      prev.filter((_, i) => i !== index).map((q, i) => ({ ...q, sort_order: i })),
    );
  }

  function moveQuestion(index: number, direction: -1 | 1) {
    setQuestions((prev) => {
      const next = [...prev];
      const target = index + direction;
      if (target < 0 || target >= next.length) return prev;
      [next[index], next[target]] = [next[target], next[index]];
      return next.map((q, i) => ({ ...q, sort_order: i }));
    });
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
      showToast(err instanceof Error ? err.message : 'Failed to delete campaign', 'error');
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
      showToast(err instanceof Error ? err.message : 'Failed to update JD', 'error');
    } finally {
      setSavingJd(false);
    }
  }

  if (loading) {
    return (
      <div className="space-y-4">
        <Skeleton className="h-12 w-full" />
        <Skeleton className="h-48 w-full" />
      </div>
    );
  }

  if (!campaign) {
    return (
      <div>
        <p className="text-[13px] text-destructive">{error ?? t('common.notFound')}</p>
        <Link href="/jobs" className="mt-2 inline-block text-[13px] text-accent hover:underline">
          {t('common.back')}
        </Link>
      </div>
    );
  }

  const campaignExpired = Boolean(
    campaign.expires_at &&
      new Date(campaign.expires_at).getTime() <= renderedAt,
  );
  const isEditable =
    !campaignExpired &&
    (['draft', 'published'] as const).includes(
      campaign.status as 'draft' | 'published',
    );

  return (
    <div className="space-y-0">
      {/* Page header */}
      <div className="flex items-start justify-between gap-4 pb-6">
        <div>
          <Link
            href="/jobs"
            className="text-[11px] font-medium uppercase tracking-widest text-muted transition-colors hover:text-accent"
          >
            ← {t('campaigns.title')}
          </Link>
          <h1 className="mt-2 text-[20px] font-semibold tracking-tight text-foreground">
            {campaign.title}
          </h1>
          <div className="mt-2 flex items-center gap-2.5">
            <Badge variant={statusBadgeVariant(campaign.status)} className="capitalize">
              {campaign.status}
            </Badge>
            <span className="font-mono text-[11px] uppercase text-muted">
              {campaign.language_preference}
            </span>
            <span className="text-[12px] text-muted">
              {t('campaigns.expires')}:{' '}
              {campaign.expires_at
                ? new Date(campaign.expires_at).toLocaleString()
                : '-'}
            </span>
          </div>
        </div>
        <div className="flex shrink-0 items-center gap-2">
          <RowActionsMenu
            ariaLabel={t('common.moreActions')}
            actions={[
              {
                label: deletingCampaign ? t('common.deleting') : t('campaigns.delete'),
                destructive: true,
                disabled: deletingCampaign,
                onSelect: () => void handleDeleteCampaign(),
              },
            ]}
          />
          {campaign.status === 'draft' && !campaignExpired && (
            <Button onClick={handlePublish}>{t('campaigns.publish')}</Button>
          )}
        </div>
      </div>

      {error && (
        <p className="mb-6 text-[13px] text-destructive">{error}</p>
      )}

      {/* Questions section */}
      {/* Section: Job Description */}
      {jd && (
        <section className="border-t border-border py-6">
          <div className="mb-5 flex items-baseline justify-between gap-4">
            <div>
              <h2 className="text-[11px] font-medium uppercase tracking-widest text-muted">
                {t('campaigns.wizardJd')}
              </h2>
            </div>
            <div className="flex items-center gap-2">
              {!showJdEditor && (
                <div className="inline-flex items-center rounded-lg border border-border bg-surface-raised p-0.5 text-xs">
                  <button
                    type="button"
                    onClick={() => setJdViewMode('markdown')}
                    className={`inline-flex items-center gap-1.5 rounded-md px-2.5 py-1 text-[12px] font-medium transition-colors ${
                      jdViewMode === 'markdown'
                        ? 'bg-surface text-foreground shadow-xs font-semibold'
                        : 'text-muted hover:text-foreground'
                    }`}
                  >
                    <Eye className="h-3.5 w-3.5 text-accent" />
                    Preview MD
                  </button>
                  <button
                    type="button"
                    onClick={() => setJdViewMode('raw')}
                    className={`inline-flex items-center gap-1.5 rounded-md px-2.5 py-1 text-[12px] font-medium transition-colors ${
                      jdViewMode === 'raw'
                        ? 'bg-surface text-foreground shadow-xs font-semibold'
                        : 'text-muted hover:text-foreground'
                    }`}
                  >
                    <Code className="h-3.5 w-3.5" />
                    {t('campaigns.jdRaw')}
                  </button>
                </div>
              )}
              {isEditable && !showJdEditor && (
                <Button
                  variant="secondary"
                  size="sm"
                  onClick={() => {
                    setEditJdText(jd.description_text);
                    setShowJdEditor(true);
                  }}
                >
                  <PencilSimple className="mr-1.5 h-3.5 w-3.5" />
                  {t('common.edit')}
                </Button>
              )}
            </div>
          </div>

          {showJdEditor ? (
            <div className="space-y-4">
              <MarkdownEditor
                value={editJdText}
                onChange={setEditJdText}
                placeholder={t('campaigns.wizardJdHint')}
                minHeight="21rem"
              />

              <div className="flex gap-2">
                <Button onClick={handleSaveJd} disabled={savingJd || !editJdText.trim()}>
                  {savingJd ? t('common.saving') : t('common.save')}
                </Button>
                <Button
                  variant="secondary"
                  onClick={() => {
                    setShowJdEditor(false);
                    setEditJdText(jd.description_text);
                  }}
                >
                  {t('common.cancel')}
                </Button>
              </div>
            </div>
          ) : (
            <div className="rounded-md border border-border-subtle bg-surface p-5">
              {jdViewMode === 'markdown' ? (
                <MarkdownPreview
                  content={jd.description_text}
                  emptyFallback={t('campaigns.jdEmpty')}
                />
              ) : (
                <pre className="whitespace-pre-wrap font-mono text-[13px] leading-relaxed text-foreground/80">
                  {jd.description_text}
                </pre>
              )}
            </div>
          )}
        </section>
      )}

      {isEditable && (
        <section className="border-t border-border py-6">
          <div className="mb-5 flex items-baseline justify-between gap-4">
            <div>
              <h2 className="text-[11px] font-medium uppercase tracking-widest text-muted">
                {t('campaigns.questionsSection')}
              </h2>
              {sentInviteCount > 0 && (
                <p className="mt-1 text-[12px] text-warning">
                  {t('campaigns.questionsFrozenNote').replace('{count}', String(sentInviteCount))}
                </p>
              )}
            </div>
          </div>

          {!showQuestionEditor ? (
            <div className="space-y-4">
              {questions.length === 0 ? (
                <p className="text-[13px] text-muted">{t('campaigns.wizardNeedQuestion')}</p>
              ) : (
                <ol className="space-y-2">
                  {questions.map((q, index) => (
                    <li
                      key={`${q.id ?? 'ro'}-${index}`}
                      className="rounded-md border border-border-subtle bg-surface p-3.5 space-y-2"
                    >
                      <p className="text-[14px] leading-snug">
                        <span className="mr-2 font-mono text-[11px] text-accent">
                          {String(index + 1).padStart(2, '0')}
                        </span>
                        {q.question_text}
                      </p>
                      <ExpectedAnswerField
                        readOnly
                        compact
                        value={q.expected_answer}
                        label={t('campaigns.expectedAnswerCampaign')}
                        hint={t('campaigns.expectedAnswerCampaignHint')}
                      />
                    </li>
                  ))}
                </ol>
              )}
              <Button onClick={() => setShowQuestionEditor(true)}>
                {t('campaigns.editQuestions')}
              </Button>
            </div>
          ) : (
            <>
              <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
                <p className={`text-[12px] font-medium ${questionsDirty ? 'text-warning' : 'text-muted'}`}>
                  {questionsDirty ? t('campaigns.questionsUnsaved') : t('campaigns.questionsSavedStatus')}
                </p>
                <Button variant="secondary" size="sm" onClick={closeQuestionEditor}>
                  {t('common.close')}
                </Button>
              </div>

              {questions.length === 0 ? (
                <p className="text-[13px] text-muted">{t('campaigns.wizardNeedQuestion')}</p>
              ) : (
                <ol className="space-y-2">
                  {questions.map((q, index) => (
                    <li
                      key={`${q.id ?? 'new'}-${index}`}
                      className="rounded-md border border-border-subtle bg-surface p-3.5"
                    >
                      <div className="flex items-start gap-3">
                        <span className="mt-0.5 shrink-0 font-mono text-[11px] text-accent">
                          {String(index + 1).padStart(2, '0')}
                        </span>
                        <div className="min-w-0 flex-1 space-y-2">
                          <p className="text-[14px] leading-snug whitespace-pre-wrap">
                            {q.question_text}
                          </p>
                          {q.question_bank_item_id && (
                            <p className="text-[11px] text-muted">
                              {t('campaigns.questionTextReadonly')}
                            </p>
                          )}
                          <ExpectedAnswerField
                            value={q.expected_answer}
                            onChange={(value) =>
                              setQuestions((prev) =>
                                prev.map((row, i) =>
                                  i === index ? { ...row, expected_answer: value } : row,
                                ),
                              )
                            }
                            label={t('campaigns.expectedAnswerCampaign')}
                            hint={t('campaigns.expectedAnswerCampaignHint')}
                            placeholder={t('campaigns.expectedAnswerPlaceholder')}
                            ariaLabel={`${t('campaigns.expectedAnswerCampaign')} ${index + 1}`}
                          />
                        </div>
                        <div className="flex shrink-0 flex-col gap-1">
                          <Button
                            variant="secondary"
                            size="sm"
                            disabled={index === 0}
                            onClick={() => moveQuestion(index, -1)}
                          >
                            {t('campaigns.wizardMoveUp')}
                          </Button>
                          <Button
                            variant="secondary"
                            size="sm"
                            disabled={index === questions.length - 1}
                            onClick={() => moveQuestion(index, 1)}
                          >
                            {t('campaigns.wizardMoveDown')}
                          </Button>
                          <Button variant="secondary" size="sm" onClick={() => removeQuestion(index)}>
                            {t('campaigns.wizardRemove')}
                          </Button>
                        </div>
                      </div>
                    </li>
                  ))}
                </ol>
              )}

              <div className="mt-4 rounded-md border border-border-subtle bg-surface p-4 space-y-3">
                <div>
                  <h3 className="text-[13px] font-medium">{t('campaigns.wizardBrowseBank')}</h3>
                  <p className="mt-0.5 text-[12px] text-muted">{t('campaigns.wizardBrowseHint')}</p>
                </div>
                <QuestionBankBrowser
                  language={campaign?.language_preference === 'vi' ? 'vi' : 'en'}
                  selectedIds={
                    new Set(
                      questions
                        .map((q) => q.question_bank_item_id)
                        .filter((qid): qid is string => Boolean(qid)),
                    )
                  }
                  onToggle={toggleBankItem}
                  maxHeightClassName=""
                  pageSize={15}
                />
              </div>

              <div className="mt-4">
                <AiProposedQuestionsPanel
                  proposals={aiProposals}
                  loading={loadingAiProposals}
                  remainingChanges={remainingProposeChanges}
                  maxChanges={maxProposeChanges}
                  onRequestProposals={() => void handleRequestAiProposals()}
                  onApply={handleApplyAiProposedQuestion}
                  onAddDirect={handleAddAiProposedQuestionDirectly}
                />
              </div>

              <div className="mt-4 grid grid-cols-1 gap-2 sm:grid-cols-2">
                <input
                  className="field-control"
                  value={newQuestionText}
                  onChange={(e) => setNewQuestionText(e.target.value)}
                  placeholder={t('campaigns.wizardCustomEn')}
                />
                <input
                  className="field-control"
                  value={newExpectedAnswer}
                  onChange={(e) => setNewExpectedAnswer(e.target.value)}
                  placeholder={t('campaigns.wizardCustomAnswerEn')}
                />
              </div>
              <div className="mt-2 flex flex-wrap gap-2">
                <Button variant="secondary" onClick={addCustomQuestion}>
                  {t('campaigns.wizardAddCustom')}
                </Button>
              </div>

              {/* Sticky save bar */}
              <div className="sticky bottom-3 z-10 -mx-1 mt-4 rounded-lg border border-border bg-surface-overlay/95 px-4 py-3 shadow-lg backdrop-blur-sm">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <p className={`text-[12px] font-medium ${questionsDirty ? 'text-warning' : 'text-muted'}`}>
                    {questionsDirty ? t('campaigns.questionsUnsaved') : t('campaigns.questionsSavedStatus')}
                  </p>
                  <Button
                    disabled={savingQuestions || !questionsDirty}
                    loading={savingQuestions}
                    onClick={() => void handleSaveQuestions()}
                  >
                    {t('campaigns.saveQuestions')}
                  </Button>
                </div>
              </div>
            </>
          )}
        </section>
      )}

      {/* Bulk CV import */}
      {isEditable && (
        <section className="border-t border-border py-6">
          <div className="mb-5">
            <h2 className="text-[11px] font-medium uppercase tracking-widest text-muted">
              {t('campaigns.bulkImport')}
            </h2>
            <p className="mt-1 text-[12px] text-muted">
              {t('campaigns.bulkImportHint', { max: MAX_BULK_CV_FILES })}
            </p>
          </div>

          <div
            className={`flex min-h-28 cursor-pointer flex-col items-center justify-center rounded-lg border-2 border-dashed border-border px-4 py-6 text-center text-[13px] text-muted transition-colors hover:border-accent/50 hover:text-foreground ${bulkUploading ? 'pointer-events-none opacity-50' : ''}`}
            onDragOver={(e) => e.preventDefault()}
            onDrop={(e) => {
              e.preventDefault();
              if (e.dataTransfer.files.length) void handleBulkUpload(e.dataTransfer.files);
            }}
            onClick={() => fileInputRef.current?.click()}
          >
            {bulkUploading ? t('campaigns.cvUploading') : t('campaigns.bulkDrop')}
            <input
              ref={fileInputRef}
              type="file"
              accept="application/pdf,.pdf"
              multiple
              className="sr-only"
              disabled={bulkUploading}
              tabIndex={-1}
              onChange={(e) => {
                if (e.target.files?.length) void handleBulkUpload(e.target.files);
                e.target.value = '';
              }}
            />
          </div>

          {importItems.filter((i) => i.status !== 'confirmed').length > 0 && (
            <div className="mt-4 overflow-x-auto rounded-lg border border-border">
              <table className="w-full min-w-[640px] table-fixed text-[13px]">
                <thead className="border-b border-border">
                  <tr>
                    {['File', 'Profile', 'Status', 'Actions'].map((h) => (
                      <th
                        key={h}
                        className={`px-4 py-2.5 text-left text-[11px] font-medium uppercase tracking-widest text-muted ${h === 'File' ? 'w-[22%]' : h === 'Profile' ? 'w-[40%]' : h === 'Status' ? 'w-[18%]' : 'w-[20%]'}`}
                      >
                        {h}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {importItems
                    .filter((i) => i.status !== 'confirmed')
                    .map((item) => (
                      <tr key={item.id} className="border-b border-border-subtle align-top last:border-0">
                        <td className="px-4 py-3 text-[12px] break-words text-muted">
                          {item.original_filename ?? '-'}
                        </td>
                        <td className="min-w-0 px-4 py-3">
                          {editImportId === item.id ? (
                            <div className="space-y-1.5">
                              <input className="field-control h-8 px-2 text-[12px]" value={editEmail} onChange={(e) => setEditEmail(e.target.value)} placeholder="Email" />
                              <input className="field-control h-8 px-2 text-[12px]" value={editName} onChange={(e) => setEditName(e.target.value)} placeholder="Full name" />
                              <input className="field-control h-8 px-2 text-[12px]" value={editPhone} onChange={(e) => setEditPhone(e.target.value)} placeholder="Phone" />
                              <div className="flex gap-1.5 pt-0.5">
                                <Button
                                  size="sm"
                                  disabled={savingImportId === item.id}
                                  loading={savingImportId === item.id}
                                  onClick={() => void saveImportDraft(item)}
                                >
                                  {t('common.save')}
                                </Button>
                                <Button
                                  variant="secondary"
                                  size="sm"
                                  onClick={() => setEditImportId(null)}
                                >
                                  {t('common.cancel')}
                                </Button>
                              </div>
                            </div>
                          ) : (
                            <div className="min-w-0 text-[12px]">
                              <div className="break-words text-foreground">{item.extracted_full_name ?? '-'}</div>
                              <div className="break-all text-muted">{item.extracted_email ?? '-'}</div>
                              {item.extracted_skills?.length > 0 && (
                                <div className="mt-1 break-words text-muted">
                                  {item.extracted_skills.slice(0, 6).join(', ')}
                                </div>
                              )}
                              <CvProfilePreview
                                preview={item.structured_preview}
                                href={`/jobs/${id}/imports/${item.id}`}
                              />
                            </div>
                          )}
                        </td>
                        <td className="px-4 py-3">
                          <ImportStatusBadge
                            status={item.status}
                            label={importStatusLabel(item.status)}
                          />
                        </td>
                        <td className="px-4 py-3">
                          <div className="flex items-center gap-1">
                            {['ready', 'needs_review', 'duplicate'].includes(item.status) && (
                              <Button size="sm" onClick={() => void confirmImportItem(item)}>
                                {t('campaigns.importConfirm')}
                              </Button>
                            )}
                            <RowActionsMenu
                              ariaLabel={t('common.moreActions')}
                              actions={[
                                ...(['ready', 'needs_review', 'duplicate'].includes(item.status)
                                  ? [{ label: t('campaigns.importEdit'), onSelect: () => startEdit(item) }]
                                  : []),
                                {
                                  label: deletingImportId === item.id ? t('common.deleting') : t('common.delete'),
                                  destructive: true,
                                  disabled: deletingImportId === item.id,
                                  onSelect: () => void removeImportItem(item),
                                },
                              ]}
                            />
                          </div>
                        </td>
                      </tr>
                    ))}
                </tbody>
              </table>
            </div>
          )}
        </section>
      )}

      {/* Candidates summary strip */}
      <section className="border-t border-border py-6">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div>
            <h2 className="text-[11px] font-medium uppercase tracking-widest text-muted">
              {t('campaigns.candidates')}
            </h2>
            <p className="mt-1.5 text-[14px] text-foreground">
              {t('campaigns.candidatesSummary').replace('{count}', String(candidateCount))}
            </p>
            <p className="mt-0.5 text-[12px] text-muted">
              {t('campaigns.candidatesManageHint')}
            </p>
          </div>
          <Button asChild className="shrink-0">
            <Link href={`/candidates?campaign=${id}`}>{t('campaigns.openCandidates')}</Link>
          </Button>
        </div>
      </section>
    </div>
  );
}
