'use client';

import { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import { useParams, useRouter } from 'next/navigation';
import { useI18n } from '@/lib/i18n';
import { apiFetch } from '@/lib/api-client';
import { CvProfilePreview, type CvStructuredPreview } from '@/components/cv-profile-preview';
import { RowActionsMenu } from '@/components/row-actions-menu';
import { ImportStatusBadge } from '@/components/import-status-badge';
import { showToast } from '@/components/toast-stack';

interface CampaignQuestion {
  id?: string;
  question_bank_item_id?: string | null;
  question_text: string;
  expected_answer: string;
  language: 'en' | 'vi';
  source: 'hr' | 'system' | 'cv_verify';
  sort_order: number;
}

interface Campaign {
  id: string;
  title: string;
  status: string;
  language_preference: string;
  expires_at: string | null;
  screen_record_optional: boolean;
}

interface CampaignCandidate {
  id: string;
  candidate_id: string;
  cv_document_id: string | null;
  cv_filename: string | null;
  status: string;
  email: string;
  full_name: string;
  phone: string | null;
  invite_token: string | null;
  invite_status: string | null;
  session_id: string | null;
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
  const [candidates, setCandidates] = useState<CampaignCandidate[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  // Add-candidate form
  const [email, setEmail] = useState('');
  const [fullName, setFullName] = useState('');
  const [phone, setPhone] = useState('');
  const [adding, setAdding] = useState(false);

  // Direct CV PDF upload per candidate
  const [uploadingCvFor, setUploadingCvFor] = useState<string | null>(null);

  // Latest generated invite URLs keyed by candidate_id
  const [inviteUrls, setInviteUrls] = useState<Record<string, string>>({});
  const [copiedFor, setCopiedFor] = useState<string | null>(null);

  const [importItems, setImportItems] = useState<ImportItem[]>([]);
  const [batchId, setBatchId] = useState<string | null>(null);
  const [bulkUploading, setBulkUploading] = useState(false);
  const [editImportId, setEditImportId] = useState<string | null>(null);
  const [deletingImportId, setDeletingImportId] = useState<string | null>(null);
  const [editEmail, setEditEmail] = useState('');
  const [editName, setEditName] = useState('');
  const [editPhone, setEditPhone] = useState('');
  const [savingImportId, setSavingImportId] = useState<string | null>(null);
  const [deletingCvFor, setDeletingCvFor] = useState<string | null>(null);
  const [deletingCandidateId, setDeletingCandidateId] = useState<string | null>(
    null,
  );
  const [deletingCampaign, setDeletingCampaign] = useState(false);
  const [questions, setQuestions] = useState<CampaignQuestion[]>([]);
  const [savingQuestions, setSavingQuestions] = useState(false);
  const [newQuestionText, setNewQuestionText] = useState('');
  const [newExpectedAnswer, setNewExpectedAnswer] = useState('');
  const [sentInviteCount, setSentInviteCount] = useState(0);
  const [showQuestionEditor, setShowQuestionEditor] = useState(false);

  const loadAll = useCallback(async () => {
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
      const candidateRows: CampaignCandidate[] = await candidatesRes.json();
      setCandidates(candidateRows);
      setSentInviteCount(
        candidateRows.filter((c) => Boolean(c.invite_token)).length,
      );
      if (importRes.ok) setImportItems(await importRes.json());
      if (questionsRes.ok) {
        const rows = await questionsRes.json();
        setQuestions(
          (rows as CampaignQuestion[]).map((q, index) => ({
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
          })),
        );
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
      await loadAll();
    } catch (err) {
      showToast(
        err instanceof Error ? err.message : 'Failed to save questions',
        'error',
      );
    } finally {
      setSavingQuestions(false);
    }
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

  async function handleAddCandidate(e: React.FormEvent) {
    e.preventDefault();
    setAdding(true);
    try {
      const res = await apiFetch(`/campaigns/${id}/candidates`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          email,
          full_name: fullName,
          phone: phone || undefined,
        }),
      });
      if (!res.ok) {
        const body = await res.json().catch(() => ({}));
        throw new Error(body.message || 'Failed to add candidate');
      }
      setEmail('');
      setFullName('');
      setPhone('');
      await loadAll();
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Failed to add candidate', 'error');
    } finally {
      setAdding(false);
    }
  }

  async function handleUploadCv(candidateId: string, file: File) {
    setUploadingCvFor(candidateId);
    try {
      const urlRes = await apiFetch(
        `/campaigns/${id}/candidates/${candidateId}/cv/upload-url`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ filename: file.name, file_size: file.size }),
        },
      );
      if (!urlRes.ok) {
        const body = await urlRes.json().catch(() => ({}));
        throw new Error(body.message || 'Failed to get upload URL');
      }
      const { upload_url, file_id } = await urlRes.json();

      const putRes = await fetch(upload_url, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/pdf' },
        body: file,
      });
      if (!putRes.ok) throw new Error(`CV upload failed (${putRes.status})`);

      const confirmRes = await apiFetch(
        `/campaigns/${id}/candidates/${candidateId}/cv/confirm`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            file_id,
            file_size: file.size,
            original_filename: file.name,
          }),
        },
      );
      if (!confirmRes.ok) {
        const body = await confirmRes.json().catch(() => ({}));
        throw new Error(body.message || 'Failed to confirm CV upload');
      }
      await loadAll();
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'CV upload failed', 'error');
    } finally {
      setUploadingCvFor(null);
    }
  }

  async function handleDeleteCv(candidate: CampaignCandidate) {
    if (!window.confirm(`Delete ${candidate.cv_filename ?? 'this CV'}?`)) return;
    setDeletingCvFor(candidate.candidate_id);
    try {
      const res = await apiFetch(
        `/campaigns/${id}/candidates/${candidate.candidate_id}/cv`,
        { method: 'DELETE' },
      );
      if (!res.ok) {
        const body = await res.json().catch(() => ({}));
        throw new Error(body.message || 'Failed to delete CV');
      }
      await loadAll();
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Failed to delete CV', 'error');
    } finally {
      setDeletingCvFor(null);
    }
  }

  async function handleRemoveCandidate(candidate: CampaignCandidate) {
    if (!window.confirm(t('campaigns.removeCandidateConfirm'))) return;
    setDeletingCandidateId(candidate.candidate_id);
    try {
      const res = await apiFetch(
        `/campaigns/${id}/candidates/${candidate.candidate_id}`,
        { method: 'DELETE' },
      );
      if (!res.ok) {
        const body = await res.json().catch(() => ({}));
        const message = Array.isArray(body.message)
          ? body.message.join(', ')
          : body.message;
        throw new Error(message || 'Failed to remove candidate');
      }
      setInviteUrls((prev) => {
        const next = { ...prev };
        delete next[candidate.candidate_id];
        return next;
      });
      await loadAll();
    } catch (err) {
      showToast(
        err instanceof Error ? err.message : 'Failed to remove candidate',
        'error',
      );
    } finally {
      setDeletingCandidateId(null);
    }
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

  async function handleGenerateInvite(candidateId: string) {
    const res = await apiFetch('/invites', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        campaign_id: id,
        candidate_id: candidateId,
        expires_at: campaign?.expires_at ?? undefined,
      }),
    });
    if (!res.ok) {
      const body = await res.json().catch(() => ({}));
      showToast(body.message || 'Failed to generate invite', 'error');
      return;
    }
    const invite = await res.json();
    const fullUrl = `${window.location.origin}${invite.invite_url}`;
    setInviteUrls((prev) => ({ ...prev, [candidateId]: fullUrl }));
    await loadAll();
  }

  async function copyInviteUrl(candidateId: string, url: string) {
    try {
      await navigator.clipboard.writeText(url);
      setCopiedFor(candidateId);
      setTimeout(() => setCopiedFor(null), 2000);
    } catch {
      showToast('Could not copy — copy the link manually.', 'warning');
    }
  }

  if (loading) {
    return (
      <div className="mx-auto max-w-5xl space-y-4">
        <div className="h-16 animate-pulse rounded-lg bg-foreground/5" />
        <div className="h-48 animate-pulse rounded-lg bg-foreground/5" />
      </div>
    );
  }

  if (!campaign) {
    return (
      <div className="mx-auto max-w-5xl">
        <p className="text-sm text-destructive">{error ?? t('common.notFound')}</p>
        <Link href="/campaigns" className="mt-2 inline-block text-sm text-accent hover:underline">
          {t('common.back')}
        </Link>
      </div>
    );
  }

  return (
    <div className="mx-auto max-w-5xl space-y-6">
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
            <div className="space-y-3">
              {questions.length === 0 ? (
                <p className="text-sm text-muted">{t('campaigns.wizardNeedQuestion')}</p>
              ) : (
                <p className="text-sm text-muted">{t('campaigns.questionsEditHint')}</p>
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
              <div className="flex justify-end">
                <button
                  type="button"
                  onClick={() => setShowQuestionEditor(false)}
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
                          <textarea
                            className="field-control min-h-[4.5rem]"
                            value={q.question_text}
                            onChange={(e) =>
                              setQuestions((prev) =>
                                prev.map((row, i) =>
                                  i === index
                                    ? { ...row, question_text: e.target.value }
                                    : row,
                                ),
                              )
                            }
                            aria-label={`Question ${index + 1}`}
                          />
                          <input
                            className="field-control"
                            value={q.expected_answer}
                            onChange={(e) =>
                              setQuestions((prev) =>
                                prev.map((row, i) =>
                                  i === index
                                    ? { ...row, expected_answer: e.target.value }
                                    : row,
                                ),
                              )
                            }
                            placeholder={t('campaigns.wizardCustomAnswerEn')}
                            aria-label={`Expected answer ${index + 1}`}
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
                <button
                  type="button"
                  className="btn btn-primary"
                  disabled={savingQuestions}
                  onClick={() => void handleSaveQuestions()}
                >
                  {savingQuestions ? t('common.loading') : t('campaigns.saveQuestions')}
                </button>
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

      {/* Manual add (secondary) */}
      <form
        onSubmit={handleAddCandidate}
        className="rounded-lg border border-border bg-surface p-5"
      >
        <h2 className="text-sm font-medium uppercase tracking-wide text-muted">
          {t('campaigns.manualAdd')}
        </h2>
        <div className="mt-3 grid grid-cols-1 gap-3 sm:grid-cols-3">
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
          disabled={adding}
          className="btn btn-primary mt-3"
        >
          {adding ? t('common.loading') : t('campaigns.addCandidate')}
        </button>
      </form>

      {/* Candidates table */}
      <div>
        <h2 className="mb-2 text-sm font-medium uppercase tracking-wide text-muted">
          {t('campaigns.candidates')} ({candidates.length})
        </h2>
        {candidates.length === 0 ? (
          <p className="rounded-lg border border-border bg-surface p-5 text-sm text-muted">
            No candidates yet. Add one above, then generate an invite link.
          </p>
        ) : (
          <div className="overflow-x-auto rounded-lg border border-border">
            <table className="w-full min-w-[56rem] text-sm">
              <thead className="bg-surface-raised text-xs uppercase tracking-wide text-muted">
                <tr>
                  <th className="px-4 py-3 text-left">Candidate</th>
                  <th className="px-4 py-3 text-left">Status</th>
                  <th className="px-4 py-3 text-left">CV</th>
                  <th className="px-4 py-3 text-left">Invite</th>
                  <th className="px-4 py-3 text-left">Review</th>
                  <th className="px-4 py-3 text-right">Actions</th>
                </tr>
              </thead>
              <tbody>
                {candidates.map((c) => (
                  <tr
                    key={c.id}
                    className="border-t border-border-subtle align-middle hover:bg-surface-raised/50"
                  >
                    <td className="px-4 py-3">
                      <div className="font-medium text-foreground">
                        {c.full_name}
                      </div>
                      <div className="text-xs text-muted">{c.email}</div>
                      {c.phone && (
                        <div className="text-xs text-muted">{c.phone}</div>
                      )}
                    </td>
                    <td className="px-4 py-3">
                      <span
                        className={`rounded-full border px-2 py-0.5 text-xs font-medium capitalize ${statusBadgeClass(c.status)}`}
                      >
                        {c.status.replace('_', ' ')}
                      </span>
                    </td>
                    <td className="max-w-[10rem] px-4 py-3">
                      {c.cv_document_id ? (
                        <div className="flex min-w-0 items-center gap-1">
                          <Link
                            href={`/cv/${c.cv_document_id}/analysis`}
                            className="min-w-0 truncate text-xs text-accent hover:underline"
                            title={c.cv_filename ?? 'CV.pdf'}
                          >
                            {c.cv_filename ?? 'CV.pdf'}
                          </Link>
                          <RowActionsMenu
                            ariaLabel={t('common.moreActions')}
                            actions={[
                              {
                                label:
                                  deletingCvFor === c.candidate_id
                                    ? t('common.deleting')
                                    : t('common.delete'),
                                destructive: true,
                                disabled: deletingCvFor === c.candidate_id,
                                onSelect: () => void handleDeleteCv(c),
                              },
                            ]}
                          />
                        </div>
                      ) : uploadingCvFor === c.candidate_id ? (
                        <span className="text-xs text-muted">
                          {t('campaigns.cvUploading')}
                        </span>
                      ) : (
                        <label className="cursor-pointer text-xs text-accent hover:underline">
                          {t('campaigns.cvUpload')}
                          <input
                            type="file"
                            accept="application/pdf,.pdf"
                            className="sr-only"
                            aria-label={`Upload CV for ${c.full_name}`}
                            onChange={(e) => {
                              const file = e.target.files?.[0];
                              e.target.value = '';
                              if (file) void handleUploadCv(c.candidate_id, file);
                            }}
                          />
                        </label>
                      )}
                    </td>
                    <td className="px-4 py-3">
                      {inviteUrls[c.candidate_id] || c.invite_token ? (
                        <div className="flex flex-col items-start gap-1.5">
                          {c.invite_status && !inviteUrls[c.candidate_id] && (
                            <span className="text-xs capitalize text-muted">
                              {c.invite_status.toLowerCase().replace('_', ' ')}
                            </span>
                          )}
                          <button
                            type="button"
                            onClick={() =>
                              copyInviteUrl(
                                c.candidate_id,
                                inviteUrls[c.candidate_id] ??
                                  `${window.location.origin}/i/${c.invite_token}`,
                              )
                            }
                            className="btn btn-secondary btn-sm"
                          >
                            {copiedFor === c.candidate_id
                              ? 'Copied'
                              : t('campaigns.copyLinkShort')}
                          </button>
                        </div>
                      ) : campaign.status === 'published' ? (
                        <button
                          type="button"
                          onClick={() => handleGenerateInvite(c.candidate_id)}
                          className="btn btn-secondary btn-sm"
                        >
                          {t('campaigns.generateInvite')}
                        </button>
                      ) : (
                        <span className="text-xs text-muted">
                          Publish campaign first
                        </span>
                      )}
                    </td>
                    <td className="px-4 py-3">
                      {c.session_id ? (
                        <Link
                          href={`/campaigns/${id}/candidates/${c.candidate_id}/review`}
                          className="text-xs font-medium text-accent hover:underline"
                        >
                          {t('review.title')}
                        </Link>
                      ) : (
                        <span className="text-xs text-muted">—</span>
                      )}
                    </td>
                    <td className="px-4 py-3 text-right">
                      <RowActionsMenu
                        ariaLabel={t('common.moreActions')}
                        actions={[
                          {
                            label:
                              deletingCandidateId === c.candidate_id
                                ? t('common.deleting')
                                : t('campaigns.removeCandidate'),
                            destructive: true,
                            disabled:
                              deletingCandidateId === c.candidate_id ||
                              c.status === 'in_progress' ||
                              c.invite_status === 'IN_PROGRESS',
                            onSelect: () => void handleRemoveCandidate(c),
                          },
                        ]}
                      />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}
