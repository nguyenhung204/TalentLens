'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import { useParams, useRouter } from 'next/navigation';
import { useI18n } from '@/lib/i18n';
import { apiFetch } from '@/lib/api-client';
import { CvProfilePreview, type CvStructuredPreview } from '@/components/cv-profile-preview';
import { RowActionsMenu } from '@/components/row-actions-menu';
import { ImportStatusBadge } from '@/components/import-status-badge';
import { showToast } from '@/components/toast-stack';
import { QuestionBankBrowser } from '@/components/question-bank-browser';
import { ExpectedAnswerField } from '@/components/expected-answer-field';
import type { QuestionBankItem } from '@/lib/question-bank';
import { answerForLanguage } from '@/lib/expected-answer';

interface CampaignQuestion {
  id?: string;
  question_bank_item_id?: string | null;
  question_text: string;
  expected_answer: string;
  language: 'en' | 'vi';
  source: 'hr' | 'system' | 'cv_verify';
  sort_order: number;
}

/** Stable snapshot for dirty detection (ignore row ids). */
function questionsFingerprint(rows: CampaignQuestion[]): string {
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

interface Campaign {
  id: string;
  title: string;
  status: string;
  language_preference: string;
  expires_at: string | null;
  screen_record_optional: boolean;
}

interface ImportItem {
  id: string;
  original_filename: string | null;
  status: string;
  extracted_email: string | null;
  extracted_full_name: string | null;
  extracted_phone: string | null;
  extracted_skills: string[];
  structured_preview: CvStructuredPreview | null;
}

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

export default function CampaignDetailPage() {
  const { id } = useParams<{ id: string }>();
  const router = useRouter();
  const { t } = useI18n();

  const [campaign, setCampaign] = useState<Campaign | null>(null);
  const [candidateCount, setCandidateCount] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [importItems, setImportItems] = useState<ImportItem[]>([]);
  const [batchId, setBatchId] = useState<string | null>(null);
  const [bulkUploading, setBulkUploading] = useState(false);
  const [editImportId, setEditImportId] = useState<string | null>(null);
  const [deletingImportId, setDeletingImportId] = useState<string | null>(null);
  const [editEmail, setEditEmail] = useState('');
  const [editName, setEditName] = useState('');
  const [editPhone, setEditPhone] = useState('');
  const [savingImportId, setSavingImportId] = useState<string | null>(null);
  const [deletingCampaign, setDeletingCampaign] = useState(false);
  const [questions, setQuestions] = useState<CampaignQuestion[]>([]);
  const [questionsBaseline, setQuestionsBaseline] = useState('');
  const [savingQuestions, setSavingQuestions] = useState(false);
  const [newQuestionText, setNewQuestionText] = useState('');
  const [newExpectedAnswer, setNewExpectedAnswer] = useState('');
  const [sentInviteCount, setSentInviteCount] = useState(0);
  const [showQuestionEditor, setShowQuestionEditor] = useState(false);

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
      const [campaignRes, candidatesRes, importRes, questionsRes] =
        await Promise.all([
          apiFetch(`/campaigns/${id}`),
          apiFetch(`/campaigns/${id}/candidates`),
          apiFetch(`/campaigns/${id}/cv-import/items`),
          apiFetch(`/campaigns/${id}/questions`),
        ]);
      if (!campaignRes.ok) throw new Error('Failed to load campaign');
      if (!candidatesRes.ok) throw new Error('Failed to load candidates');
      const campaignData = await campaignRes.json();
      setCampaign(campaignData);
      const candidateRows: {
        invite_token: string | null;
      }[] = await candidatesRes.json();
      setCandidateCount(candidateRows.length);
      setSentInviteCount(
        candidateRows.filter((c) => Boolean(c.invite_token)).length,
      );
      if (importRes.ok) setImportItems(await importRes.json());
      if (questionsRes.ok) {
        const rows = await questionsRes.json();
        const mapped = (rows as CampaignQuestion[]).map((q, index) => ({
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
        // Polling must not wipe in-progress HR edits.
        if (opts?.forceQuestions || !questionsDirtyRef.current) {
          setQuestions(mapped);
          setQuestionsBaseline(questionsFingerprint(mapped));
        }
      }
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

  useEffect(() => {
    // If there are no questions yet (after data loading), keep the editor
    // visible so HR can add them.
    if (!loading && questions.length === 0) setShowQuestionEditor(true);
  }, [loading, questions.length]);

  useEffect(() => {
    if (campaign?.status !== 'draft' && campaign?.status !== 'published') return;
    // Poll while any import is still in flight (works for published too).
    const hasPending = importItems.some((i) =>
      ['pending', 'uploading', 'extracting'].includes(i.status),
    );
    if (!hasPending) return;
    const timer = setInterval(() => void loadAll(), 5000);
    return () => clearInterval(timer);
  }, [campaign?.status, importItems, loadAll]);

  async function ensureBatch(): Promise<string> {
    if (batchId) return batchId;
    const res = await apiFetch(`/campaigns/${id}/cv-import/batches`, {
      method: 'POST',
    });
    if (!res.ok) {
      const body = await res.json().catch(() => ({}));
      throw new Error(body.message || 'Failed to create import batch');
    }
    const batch = await res.json();
    setBatchId(batch.id);
    return batch.id as string;
  }

  async function handleBulkUpload(files: FileList | File[]) {
    setBulkUploading(true);
    try {
      const list = Array.from(files);
      const pdfs = list.filter((f) => f.name.toLowerCase().endsWith('.pdf'));
      if (pdfs.length === 0) {
        throw new Error('Only PDF files are supported');
      }

      const currentBatchId = await ensureBatch();
      const failures: string[] = [];

      for (const file of pdfs) {
        const urlRes = await apiFetch(
          `/campaigns/${id}/cv-import/batches/${currentBatchId}/upload-url`,
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              filename: file.name,
              file_size: file.size,
            }),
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
          `/campaigns/${id}/cv-import/batches/${currentBatchId}/confirm`,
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

      await loadAll();
      if (failures.length > 0) {
        failures.forEach((f) => showToast(f, 'error'));
      }
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Bulk upload failed', 'error');
    } finally {
      setBulkUploading(false);
    }
  }

  function startEdit(item: ImportItem) {
    setEditImportId(item.id);
    setEditEmail(item.extracted_email ?? '');
    setEditName(item.extracted_full_name ?? '');
    setEditPhone(item.extracted_phone ?? '');
  }

  async function saveImportDraft(item: ImportItem) {
    setSavingImportId(item.id);
    try {
      const res = await apiFetch(`/campaigns/${id}/cv-import/items/${item.id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          email: editEmail,
          full_name: editName,
          phone: editPhone || undefined,
        }),
      });
      if (!res.ok) {
        const body = await res.json().catch(() => ({}));
        throw new Error(body.message || 'Failed to save changes');
      }
      setEditImportId(null);
      showToast(t('common.saved'), 'success');
      await loadAll();
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Failed to save changes', 'error');
    } finally {
      setSavingImportId(null);
    }
  }

  async function confirmImportItem(item: ImportItem) {
    if (!item.extracted_email?.trim() || !item.extracted_full_name?.trim()) {
      startEdit(item);
      showToast(t('campaigns.importMissingContact'), 'warning');
      return;
    }
    const res = await apiFetch(`/campaigns/${id}/cv-import/items/${item.id}/confirm`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        email: item.extracted_email,
        full_name: item.extracted_full_name,
        phone: item.extracted_phone || undefined,
      }),
    });
    if (!res.ok) {
      const body = await res.json().catch(() => ({}));
      showToast(body.message || 'Failed to confirm import', 'error');
      return;
    }
    showToast(t('campaigns.importConfirmed'), 'success');
    await loadAll();
  }

  async function removeImportItem(item: ImportItem) {
    if (!window.confirm(`Delete ${item.original_filename ?? 'this CV'}?`)) return;
    setDeletingImportId(item.id);
    try {
      const res = await apiFetch(
        `/campaigns/${id}/cv-import/items/${item.id}`,
        { method: 'DELETE' },
      );
      if (!res.ok) {
        const body = await res.json().catch(() => ({}));
        throw new Error(body.message || 'Failed to delete CV');
      }
      if (editImportId === item.id) setEditImportId(null);
      await loadAll();
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Failed to delete CV', 'error');
    } finally {
      setDeletingImportId(null);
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
      case 'duplicate':
        return t('campaigns.importDuplicate');
      case 'confirmed':
        return t('campaigns.importConfirmed');
      default:
        return status;
    }
  }

  async function handlePublish() {
    const res = await apiFetch(`/campaigns/${id}/publish`, { method: 'POST' });
    if (!res.ok) {
      const body = await res.json().catch(() => ({}));
      showToast(body.message || 'Failed to publish', 'error');
      return;
    }
    showToast('Campaign published. You can now generate invite links.', 'success');
    await loadAll();
  }

  async function handleSaveQuestions() {
    if (questions.length === 0) {
      showToast(t('campaigns.wizardNeedQuestion'), 'warning');
      return;
    }
    setSavingQuestions(true);
    try {
      const payload = questions.map((q, index) => ({
        question_bank_item_id: q.question_bank_item_id || undefined,
        question_text: q.question_text,
        expected_answer: q.expected_answer,
        language: q.language,
        source: q.source,
        sort_order: index,
      }));
      const res = await apiFetch(`/campaigns/${id}/questions`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ questions: payload }),
      });
      if (!res.ok) {
        const body = await res.json().catch(() => ({}));
        throw new Error(body.message || 'Failed to save questions');
      }
      showToast(t('campaigns.questionsSaved'), 'success');
      await loadAll({ forceQuestions: true });
    } catch (err) {
      showToast(
        err instanceof Error ? err.message : 'Failed to save questions',
        'error',
      );
    } finally {
      setSavingQuestions(false);
    }
  }

  function closeQuestionEditor() {
    if (questionsDirty) {
      // Discard local edits and restore last saved campaign_questions.
      void loadAll({ forceQuestions: true }).finally(() => {
        setShowQuestionEditor(false);
      });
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
        language: (campaign?.language_preference === 'vi' ? 'vi' : 'en') as
          | 'en'
          | 'vi',
        source: 'hr',
        sort_order: prev.length,
      },
    ]);
    setNewQuestionText('');
    setNewExpectedAnswer('');
  }

  function toggleBankItem(item: QuestionBankItem) {
    const language = (campaign?.language_preference === 'vi' ? 'vi' : 'en') as
      | 'en'
      | 'vi';
    setQuestions((prev) => {
      const exists = prev.some((q) => q.question_bank_item_id === item.id);
      if (exists) {
        return prev
          .filter((q) => q.question_bank_item_id !== item.id)
          .map((q, i) => ({ ...q, sort_order: i }));
      }
      const text =
        language === 'vi'
          ? item.question_text_vi || item.question_text_en
          : item.question_text_en;
      const answer = answerForLanguage(
        language,
        item.expected_answer_en,
        item.expected_answer_vi,
      );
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
    if (!window.confirm(t('campaigns.deleteConfirm'))) return;
    setDeletingCampaign(true);
    try {
      const res = await apiFetch(`/campaigns/${id}`, { method: 'DELETE' });
      if (!res.ok) {
        const body = await res.json().catch(() => ({}));
        const message = Array.isArray(body.message)
          ? body.message.join(', ')
          : body.message;
        throw new Error(message || 'Failed to delete campaign');
      }
      router.push('/campaigns');
    } catch (err) {
      showToast(
        err instanceof Error ? err.message : 'Failed to delete campaign',
        'error',
      );
      setDeletingCampaign(false);
    }
  }

  if (loading) {
    return (
      <div className="space-y-4">
        <div className="h-16 animate-pulse rounded-lg bg-foreground/5" />
        <div className="h-48 animate-pulse rounded-lg bg-foreground/5" />
      </div>
    );
  }

  if (!campaign) {
    return (
      <div>
        <p className="text-sm text-destructive">{error ?? t('common.notFound')}</p>
        <Link href="/campaigns" className="mt-2 inline-block text-sm text-accent hover:underline">
          {t('common.back')}
        </Link>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex items-start justify-between gap-4">
        <div>
          <Link href="/campaigns" className="text-xs text-muted hover:text-accent">
            ← {t('campaigns.title')}
          </Link>
          <h1 className="mt-1 text-lg font-semibold text-foreground">
            {campaign.title}
          </h1>
          <div className="mt-1.5 flex items-center gap-2 text-xs text-muted">
            <span
              className={`rounded-full border px-2 py-0.5 font-medium capitalize ${statusBadgeClass(campaign.status)}`}
            >
              {campaign.status}
            </span>
            <span className="uppercase">{campaign.language_preference}</span>
            <span>
              {t('campaigns.expires')}:{' '}
              {campaign.expires_at
                ? new Date(campaign.expires_at).toLocaleString()
                : '—'}
            </span>
          </div>
        </div>
        <div className="flex shrink-0 items-center gap-2">
          <RowActionsMenu
            ariaLabel={t('common.moreActions')}
            actions={[
              {
                label: deletingCampaign
                  ? t('common.deleting')
                  : t('campaigns.delete'),
                destructive: true,
                disabled: deletingCampaign,
                onSelect: () => void handleDeleteCampaign(),
              },
            ]}
          />
          {campaign.status === 'draft' && (
            <button
              type="button"
              onClick={handlePublish}
              className="btn btn-primary"
            >
              {t('campaigns.publish')}
            </button>
          )}
        </div>
      </div>

      {(['draft', 'published'] as const).includes(
        campaign.status as 'draft' | 'published',
      ) && (
        <section className="rounded-lg border border-border bg-surface p-5 space-y-4">
          <div>
            <h2 className="text-sm font-medium uppercase tracking-wide text-muted">
              {t('campaigns.questionsSection')}
            </h2>
            {showQuestionEditor && (
              <p className="mt-1 text-xs text-muted">
                {t('campaigns.questionsEditHint')}
              </p>
            )}
            {sentInviteCount > 0 && (
              <p className="mt-1 text-xs text-warning">
                {t('campaigns.questionsFrozenNote').replace(
                  '{count}',
                  String(sentInviteCount),
                )}
              </p>
            )}
          </div>

          {!showQuestionEditor ? (
            <div className="space-y-4">
              {questions.length === 0 ? (
                <p className="text-sm text-muted">{t('campaigns.wizardNeedQuestion')}</p>
              ) : (
                <ol className="space-y-3">
                  {questions.map((q, index) => (
                    <li
                      key={`${q.id ?? 'ro'}-${index}`}
                      className="rounded-md border border-border-subtle p-3 space-y-2"
                    >
                      <p className="text-sm leading-snug">
                        <span className="mr-1.5 text-xs text-muted">
                          {index + 1}.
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
              <button
                type="button"
                onClick={() => setShowQuestionEditor(true)}
                className="btn btn-primary"
              >
                {t('campaigns.editQuestions')}
              </button>
            </div>
          ) : (
            <>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <p
                  className={`text-xs font-medium ${
                    questionsDirty ? 'text-warning' : 'text-muted'
                  }`}
                >
                  {questionsDirty
                    ? t('campaigns.questionsUnsaved')
                    : t('campaigns.questionsSavedStatus')}
                </p>
                <button
                  type="button"
                  onClick={closeQuestionEditor}
                  className="btn btn-secondary btn-sm"
                >
                  {t('common.close')}
                </button>
              </div>

              {questions.length === 0 ? (
                <p className="text-sm text-muted">{t('campaigns.wizardNeedQuestion')}</p>
              ) : (
                <ol className="space-y-3">
                  {questions.map((q, index) => (
                    <li
                      key={`${q.id ?? 'new'}-${index}`}
                      className="rounded-md border border-border-subtle p-3"
                    >
                      <div className="flex items-start gap-3">
                        <span className="mt-0.5 w-5 shrink-0 text-xs text-muted">
                          {index + 1}.
                        </span>
                        <div className="min-w-0 flex-1 space-y-2">
                          <div>
                            <p
                              className="text-sm leading-snug whitespace-pre-wrap"
                              aria-label={`Question ${index + 1}`}
                            >
                              {q.question_text}
                            </p>
                            {q.question_bank_item_id ? (
                              <p className="mt-0.5 text-[11px] leading-snug text-muted">
                                {t('campaigns.questionTextReadonly')}
                              </p>
                            ) : null}
                          </div>
                          <ExpectedAnswerField
                            value={q.expected_answer}
                            onChange={(value) =>
                              setQuestions((prev) =>
                                prev.map((row, i) =>
                                  i === index
                                    ? { ...row, expected_answer: value }
                                    : row,
                                ),
                              )
                            }
                            label={t('campaigns.expectedAnswerCampaign')}
                            hint={t('campaigns.expectedAnswerCampaignHint')}
                            placeholder={t(
                              'campaigns.expectedAnswerPlaceholder',
                            )}
                            ariaLabel={`${t('campaigns.expectedAnswerCampaign')} ${index + 1}`}
                          />
                        </div>
                        <div className="flex shrink-0 flex-col gap-1">
                          <button
                            type="button"
                            className="btn btn-secondary btn-sm"
                            disabled={index === 0}
                            onClick={() => moveQuestion(index, -1)}
                          >
                            {t('campaigns.wizardMoveUp')}
                          </button>
                          <button
                            type="button"
                            className="btn btn-secondary btn-sm"
                            disabled={index === questions.length - 1}
                            onClick={() => moveQuestion(index, 1)}
                          >
                            {t('campaigns.wizardMoveDown')}
                          </button>
                          <button
                            type="button"
                            className="btn btn-secondary btn-sm"
                            onClick={() => removeQuestion(index)}
                          >
                            {t('campaigns.wizardRemove')}
                          </button>
                        </div>
                      </div>
                    </li>
                  ))}
                </ol>
              )}

              <div className="rounded-md border border-border-subtle p-3 space-y-2">
                <div>
                  <h3 className="text-sm font-medium">
                    {t('campaigns.wizardBrowseBank')}
                  </h3>
                  <p className="mt-0.5 text-xs text-muted">
                    {t('campaigns.wizardBrowseHint')}
                  </p>
                </div>
                <QuestionBankBrowser
                  language={
                    campaign?.language_preference === 'vi' ? 'vi' : 'en'
                  }
                  selectedIds={
                    new Set(
                      questions
                        .map((q) => q.question_bank_item_id)
                        .filter((qid): qid is string => Boolean(qid)),
                    )
                  }
                  onToggle={toggleBankItem}
                  maxHeightClassName="max-h-64"
                  pageSize={20}
                />
              </div>

              <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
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
              <div className="flex flex-wrap gap-2">
                <button
                  type="button"
                  className="btn btn-secondary"
                  onClick={addCustomQuestion}
                >
                  {t('campaigns.wizardAddCustom')}
                </button>
              </div>

              <div className="sticky bottom-3 z-10 -mx-1 mt-2 rounded-lg border border-border bg-surface/95 px-3 py-2.5 shadow-md backdrop-blur supports-[backdrop-filter]:bg-surface/90">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <p
                    className={`text-xs font-medium ${
                      questionsDirty ? 'text-warning' : 'text-muted'
                    }`}
                  >
                    {questionsDirty
                      ? t('campaigns.questionsUnsaved')
                      : t('campaigns.questionsSavedStatus')}
                  </p>
                  <button
                    type="button"
                    className="btn btn-primary"
                    disabled={savingQuestions || !questionsDirty}
                    onClick={() => void handleSaveQuestions()}
                  >
                    {savingQuestions
                      ? t('common.loading')
                      : t('campaigns.saveQuestions')}
                  </button>
                </div>
              </div>
            </>
          )}
        </section>
      )}

      {(['draft', 'published'] as const).includes(
        campaign.status as 'draft' | 'published',
      ) && (
        <section className="rounded-lg border border-border bg-surface p-5 space-y-4">
          <div>
            <h2 className="text-sm font-medium uppercase tracking-wide text-muted">
              {t('campaigns.bulkImport')}
            </h2>
            <p className="mt-1 text-xs text-muted">{t('campaigns.bulkImportHint')}</p>
          </div>
          <label
            className={`flex min-h-28 cursor-pointer flex-col items-center justify-center rounded-lg border-2 border-dashed border-border px-4 py-6 text-center text-sm text-muted hover:border-accent/40 ${bulkUploading ? 'opacity-50' : ''}`}
            onDragOver={(e) => e.preventDefault()}
            onDrop={(e) => {
              e.preventDefault();
              if (e.dataTransfer.files.length) void handleBulkUpload(e.dataTransfer.files);
            }}
          >
            {bulkUploading ? t('campaigns.cvUploading') : t('campaigns.bulkDrop')}
            <input
              type="file"
              accept="application/pdf,.pdf"
              multiple
              className="sr-only"
              disabled={bulkUploading}
              onChange={(e) => {
                if (e.target.files?.length) void handleBulkUpload(e.target.files);
                e.target.value = '';
              }}
            />
          </label>

          {importItems.filter((i) => i.status !== 'confirmed').length > 0 && (
            <div className="overflow-x-auto rounded-lg border border-border">
              <table className="w-full min-w-[640px] table-fixed text-sm">
                <thead className="bg-surface-raised text-xs uppercase text-muted">
                  <tr>
                    <th className="w-[22%] px-4 py-2 text-left">File</th>
                    <th className="w-[40%] px-4 py-2 text-left">Profile</th>
                    <th className="w-[18%] px-4 py-2 text-left">Status</th>
                    <th className="w-[20%] px-4 py-2 text-left">Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {importItems
                    .filter((i) => i.status !== 'confirmed')
                    .map((item) => (
                      <tr key={item.id} className="border-t border-border-subtle align-top">
                        <td className="px-4 py-3 text-xs break-words">{item.original_filename ?? '—'}</td>
                        <td className="min-w-0 px-4 py-3">
                          {editImportId === item.id ? (
                            <div className="space-y-1.5">
                              <input className="field-control h-8 px-2 text-xs" value={editEmail} onChange={(e) => setEditEmail(e.target.value)} placeholder="Email" />
                              <input className="field-control h-8 px-2 text-xs" value={editName} onChange={(e) => setEditName(e.target.value)} placeholder="Full name" />
                              <input className="field-control h-8 px-2 text-xs" value={editPhone} onChange={(e) => setEditPhone(e.target.value)} placeholder="Phone" />
                              <div className="flex gap-1.5 pt-0.5">
                                <button
                                  type="button"
                                  disabled={savingImportId === item.id}
                                  className="btn btn-primary btn-sm"
                                  onClick={() => void saveImportDraft(item)}
                                >
                                  {savingImportId === item.id ? t('common.loading') : t('common.save')}
                                </button>
                                <button
                                  type="button"
                                  className="btn btn-secondary btn-sm"
                                  onClick={() => setEditImportId(null)}
                                >
                                  {t('common.cancel')}
                                </button>
                              </div>
                            </div>
                          ) : (
                            <div className="min-w-0 text-xs">
                              <div className="break-words">{item.extracted_full_name ?? '—'}</div>
                              <div className="break-all text-muted">{item.extracted_email ?? '—'}</div>
                              {item.extracted_skills?.length > 0 && (
                                <div className="mt-1 break-words text-muted">
                                  {item.extracted_skills.slice(0, 6).join(', ')}
                                </div>
                              )}
                              <CvProfilePreview
                                preview={item.structured_preview}
                                href={`/campaigns/${id}/imports/${item.id}`}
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
                              <button
                                type="button"
                                className="btn btn-primary btn-sm"
                                onClick={() => void confirmImportItem(item)}
                              >
                                {t('campaigns.importConfirm')}
                              </button>
                            )}
                            <RowActionsMenu
                              ariaLabel={t('common.moreActions')}
                              actions={[
                                ...(['ready', 'needs_review', 'duplicate'].includes(item.status)
                                  ? [
                                      {
                                        label: t('campaigns.importEdit'),
                                        onSelect: () => startEdit(item),
                                      },
                                    ]
                                  : []),
                                {
                                  label:
                                    deletingImportId === item.id
                                      ? t('common.deleting')
                                      : t('common.delete'),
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

      {/* Candidates — managed on the dedicated Candidates screen */}
      <section className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-border bg-surface p-5">
        <div>
          <h2 className="text-sm font-medium uppercase tracking-wide text-muted">
            {t('campaigns.candidates')}
          </h2>
          <p className="mt-1 text-sm text-foreground">
            {t('campaigns.candidatesSummary').replace(
              '{count}',
              String(candidateCount),
            )}
          </p>
          <p className="mt-1 text-xs text-muted">
            {t('campaigns.candidatesManageHint')}
          </p>
        </div>
        <Link
          href={`/candidates?campaign=${id}`}
          className="btn btn-primary shrink-0"
        >
          {t('campaigns.openCandidates')}
        </Link>
      </section>
    </div>
  );
}
