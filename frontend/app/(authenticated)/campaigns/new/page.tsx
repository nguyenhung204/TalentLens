'use client';

import { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useOrgStore } from '@/stores/org-store';
import { apiFetch } from '@/lib/api-client';
import { useI18n } from '@/lib/i18n';
import { CvProfilePreview, type CvStructuredPreview } from '@/components/cv-profile-preview';
import { RowActionsMenu } from '@/components/row-actions-menu';
import { ImportStatusBadge } from '@/components/import-status-badge';
import { showToast } from '@/components/toast-stack';

interface RecommendedQuestion {
  id: string;
  question_text_en: string;
  question_text_vi: string | null;
  expected_answer_en: string | null;
  expected_answer_vi: string | null;
  tags: string[];
  recommendation_score: number;
}

interface SelectedQuestion {
  question_bank_item_id?: string;
  question_text: string;
  expected_answer: string;
  language: 'en' | 'vi';
  source: 'hr' | 'system';
  sort_order: number;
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

const STEPS = ['basics', 'questions', 'cvs'] as const;
type Step = (typeof STEPS)[number];

export default function NewCampaignPage() {
  const { t } = useI18n();
  const router = useRouter();
  const currentOrgId = useOrgStore((s) => s.currentOrgId);

  const [step, setStep] = useState<Step>('basics');
  const [campaignId, setCampaignId] = useState<string | null>(null);
  const [language, setLanguage] = useState<'en' | 'vi'>('vi');

  const [title, setTitle] = useState('');
  const [jdText, setJdText] = useState('');
  const [expiresAt, setExpiresAt] = useState('');
  const [screenOptional, setScreenOptional] = useState(false);

  const [recommended, setRecommended] = useState<RecommendedQuestion[]>([]);
  const [selected, setSelected] = useState<SelectedQuestion[]>([]);
  const [customEn, setCustomEn] = useState('');
  const [customVi, setCustomVi] = useState('');
  const [customAnswerEn, setCustomAnswerEn] = useState('');
  const [customAnswerVi, setCustomAnswerVi] = useState('');

  const [batchId, setBatchId] = useState<string | null>(null);
  const [importItems, setImportItems] = useState<ImportItem[]>([]);
  const [uploading, setUploading] = useState(false);
  const [editItem, setEditItem] = useState<ImportItem | null>(null);
  const [deletingItemId, setDeletingItemId] = useState<string | null>(null);
  const [savingItemId, setSavingItemId] = useState<string | null>(null);
  const [editEmail, setEditEmail] = useState('');
  const [editName, setEditName] = useState('');
  const [editPhone, setEditPhone] = useState('');

  const [saving, setSaving] = useState(false);

  const inputClass = 'field-control';

  const loadRecommendations = useCallback(async (id: string) => {
    const res = await apiFetch(`/campaigns/${id}/questions/recommendations?limit=30`);
    if (res.ok) setRecommended(await res.json());
  }, []);

  const loadImportItems = useCallback(async (id: string) => {
    const res = await apiFetch(`/campaigns/${id}/cv-import/items`);
    if (res.ok) setImportItems(await res.json());
  }, []);

  useEffect(() => {
    if (step === 'questions' && campaignId) void loadRecommendations(campaignId);
  }, [step, campaignId, loadRecommendations]);

  useEffect(() => {
    if (step !== 'cvs' || !campaignId) return;
    void loadImportItems(campaignId);
    const timer = setInterval(() => void loadImportItems(campaignId), 4000);
    return () => clearInterval(timer);
  }, [step, campaignId, loadImportItems]);

  function toggleRecommended(q: RecommendedQuestion) {
    const exists = selected.find((s) => s.question_bank_item_id === q.id);
    if (exists) {
      setSelected((prev) =>
        prev
          .filter((s) => s.question_bank_item_id !== q.id)
          .map((s, i) => ({ ...s, sort_order: i })),
      );
      return;
    }
    const text =
      language === 'vi'
        ? q.question_text_vi || q.question_text_en
        : q.question_text_en;
    const answer =
      language === 'vi'
        ? q.expected_answer_vi || q.expected_answer_en || ''
        : q.expected_answer_en || '';
    setSelected((prev) => [
      ...prev,
      {
        question_bank_item_id: q.id,
        question_text: text,
        expected_answer: answer || '',
        language,
        source: 'system',
        sort_order: prev.length,
      },
    ]);
  }

  function moveQuestion(index: number, dir: -1 | 1) {
    const next = index + dir;
    if (next < 0 || next >= selected.length) return;
    const copy = [...selected];
    [copy[index], copy[next]] = [copy[next], copy[index]];
    setSelected(copy.map((q, i) => ({ ...q, sort_order: i })));
  }

  function addCustomQuestion() {
    const text = language === 'vi' ? customVi || customEn : customEn || customVi;
    if (!text.trim()) return;
    const answer =
      language === 'vi'
        ? customAnswerVi || customAnswerEn
        : customAnswerEn || customAnswerVi;
    setSelected((prev) => [
      ...prev,
      {
        question_text: text.trim(),
        expected_answer: answer?.trim() || '',
        language,
        source: 'hr',
        sort_order: prev.length,
      },
    ]);
    setCustomEn('');
    setCustomVi('');
    setCustomAnswerEn('');
    setCustomAnswerVi('');
  }

  async function createCampaign() {
    if (!currentOrgId) {
      showToast(t('campaigns.needOrg'), 'warning');
      return;
    }
    setSaving(true);
    try {
      const res = await apiFetch('/campaigns/with-jd', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          organization_id: currentOrgId,
          title,
          jd_text: jdText,
          language_preference: language,
          expires_at: expiresAt ? new Date(expiresAt).toISOString() : undefined,
          screen_record_optional: screenOptional,
        }),
      });
      if (!res.ok) {
        const body = await res.json().catch(() => ({}));
        throw new Error(body.message || 'Failed to create campaign');
      }
      const campaign = await res.json();
      setCampaignId(campaign.id);
      setStep('questions');
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Error', 'error');
    } finally {
      setSaving(false);
    }
  }

  async function saveQuestions() {
    if (!campaignId) return;
    if (selected.length === 0) {
      showToast(t('campaigns.wizardNeedQuestion'), 'warning');
      return;
    }
    setSaving(true);
    try {
      const res = await apiFetch(`/campaigns/${campaignId}/questions`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ questions: selected }),
      });
      if (!res.ok) {
        const body = await res.json().catch(() => ({}));
        throw new Error(body.message || 'Failed to save questions');
      }
      const batchRes = await apiFetch(`/campaigns/${campaignId}/cv-import/batches`, {
        method: 'POST',
      });
      if (!batchRes.ok) {
        const body = await batchRes.json().catch(() => ({}));
        throw new Error(body.message || 'Failed to create CV import batch');
      }
      const batch = await batchRes.json();
      setBatchId(batch.id);
      setStep('cvs');
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Error', 'error');
    } finally {
      setSaving(false);
    }
  }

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
      const pdfs = Array.from(files).filter((f) =>
        f.name.toLowerCase().endsWith('.pdf'),
      );
      if (pdfs.length === 0) {
        throw new Error('Only PDF files are supported');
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

  function startEdit(item: ImportItem) {
    setEditItem(item);
    setEditEmail(item.extracted_email ?? '');
    setEditName(item.extracted_full_name ?? '');
    setEditPhone(item.extracted_phone ?? '');
  }

  async function saveImportDraft(item: ImportItem) {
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

  async function confirmImportItem(item: ImportItem) {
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

  async function removeImportItem(item: ImportItem) {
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
      case 'duplicate':
        return t('campaigns.importDuplicate');
      case 'confirmed':
        return t('campaigns.importConfirmed');
      default:
        return status;
    }
  }

  return (
    <div className="mx-auto max-w-4xl space-y-6">
      <div>
        <Link href="/campaigns" className="text-xs text-muted hover:text-accent">
          ← {t('campaigns.title')}
        </Link>
        <h1 className="mt-1 text-lg font-semibold">{t('campaigns.create')}</h1>
        <div className="mt-3 flex gap-2 text-xs">
          {STEPS.map((s, i) => (
            <span
              key={s}
              className={`rounded-full px-3 py-1 font-medium ${
                step === s
                  ? 'bg-accent text-white'
                  : STEPS.indexOf(step) > i
                    ? 'bg-accent/15 text-accent'
                    : 'bg-muted/10 text-muted'
              }`}
            >
              {s === 'basics'
                ? t('campaigns.wizardStepBasics')
                : s === 'questions'
                  ? t('campaigns.wizardStepQuestions')
                  : t('campaigns.wizardStepCvs')}
            </span>
          ))}
        </div>
      </div>

      {step === 'basics' && (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void createCampaign();
          }}
          className="rounded-lg border border-border bg-surface p-5 space-y-4"
        >
          <div>
            <label htmlFor="campaign-title" className="text-sm font-medium mb-1.5 block">
              {t('campaigns.fieldTitle')}
            </label>
            <input id="campaign-title" className={inputClass} value={title} onChange={(e) => setTitle(e.target.value)} required />
          </div>
          <div>
            <label htmlFor="campaign-jd" className="text-sm font-medium mb-1.5 block">
              {t('campaigns.fieldJd')}
            </label>
            <textarea id="campaign-jd" className={`${inputClass} min-h-40`} value={jdText} onChange={(e) => setJdText(e.target.value)} required />
          </div>
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <div>
              <label htmlFor="campaign-language" className="text-sm font-medium mb-1.5 block">
                {t('campaigns.fieldLanguage')}
              </label>
              <select id="campaign-language" className={inputClass} value={language} onChange={(e) => setLanguage(e.target.value as 'en' | 'vi')}>
                <option value="vi">Tiếng Việt</option>
                <option value="en">English</option>
              </select>
            </div>
            <div>
              <label htmlFor="campaign-expires" className="text-sm font-medium mb-1.5 block">
                {t('campaigns.expires')}
              </label>
              <input id="campaign-expires" type="datetime-local" className={inputClass} value={expiresAt} onChange={(e) => setExpiresAt(e.target.value)} />
            </div>
          </div>
          <label className="flex items-center gap-2 text-sm">
            <input type="checkbox" checked={screenOptional} onChange={(e) => setScreenOptional(e.target.checked)} />
            {t('campaigns.fieldScreenOptional')}
          </label>
          <button type="submit" disabled={saving} className="btn btn-primary">
            {saving ? t('common.loading') : t('common.next')}
          </button>
        </form>
      )}

      {step === 'questions' && (
        <div className="space-y-6">
          <section className="rounded-lg border border-border bg-surface p-5 space-y-3">
            <h2 className="text-sm font-medium">{t('campaigns.wizardRecommended')}</h2>
            <p className="text-xs text-muted">{t('campaigns.wizardRecommendedHint')}</p>
            <div className="max-h-64 space-y-2 overflow-y-auto">
              {recommended.map((q) => {
                const checked = selected.some((s) => s.question_bank_item_id === q.id);
                return (
                  <label key={q.id} className="flex cursor-pointer gap-3 rounded-md border border-border-subtle p-3 hover:bg-surface-raised">
                    <input type="checkbox" checked={checked} onChange={() => toggleRecommended(q)} />
                    <div className="min-w-0">
                      <p className="text-sm font-medium">{language === 'vi' ? q.question_text_vi || q.question_text_en : q.question_text_en}</p>
                      {q.tags?.length > 0 && (
                        <p className="mt-1 text-xs text-muted">{q.tags.slice(0, 4).join(' · ')}</p>
                      )}
                    </div>
                  </label>
                );
              })}
            </div>
          </section>

          <section className="rounded-lg border border-border bg-surface p-5 space-y-3">
            <h2 className="text-sm font-medium">{t('campaigns.wizardCustom')}</h2>
            <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
              <textarea className={inputClass} rows={2} placeholder={t('campaigns.wizardCustomEn')} value={customEn} onChange={(e) => setCustomEn(e.target.value)} />
              <textarea className={inputClass} rows={2} placeholder={t('campaigns.wizardCustomVi')} value={customVi} onChange={(e) => setCustomVi(e.target.value)} />
              <textarea className={inputClass} rows={2} placeholder={t('campaigns.wizardCustomAnswerEn')} value={customAnswerEn} onChange={(e) => setCustomAnswerEn(e.target.value)} />
              <textarea className={inputClass} rows={2} placeholder={t('campaigns.wizardCustomAnswerVi')} value={customAnswerVi} onChange={(e) => setCustomAnswerVi(e.target.value)} />
            </div>
            <button type="button" onClick={addCustomQuestion} className="btn btn-secondary">
              {t('campaigns.wizardAddCustom')}
            </button>
          </section>

          <section className="rounded-lg border border-border bg-surface p-5 space-y-3">
            <h2 className="text-sm font-medium">{t('campaigns.wizardSelected')} ({selected.length})</h2>
            {selected.length === 0 ? (
              <p className="text-sm text-muted">{t('campaigns.wizardNeedQuestion')}</p>
            ) : (
              <ol className="space-y-2">
                {selected.map((q, index) => (
                  <li key={`${q.question_bank_item_id ?? 'custom'}-${index}`} className="flex items-start gap-2 rounded-md border border-border-subtle p-3">
                    <span className="text-xs text-muted w-5">{index + 1}.</span>
                    <div className="flex-1 min-w-0">
                      <p className="text-sm">{q.question_text}</p>
                      <p className="text-xs text-muted capitalize">{q.source}</p>
                    </div>
                    <div className="flex shrink-0 gap-1">
                      <button type="button" onClick={() => moveQuestion(index, -1)} className="rounded border border-border px-2 py-1 text-xs">{t('campaigns.wizardMoveUp')}</button>
                      <button type="button" onClick={() => moveQuestion(index, 1)} className="rounded border border-border px-2 py-1 text-xs">{t('campaigns.wizardMoveDown')}</button>
                      <button type="button" onClick={() => setSelected((prev) => prev.filter((_, i) => i !== index).map((s, i) => ({ ...s, sort_order: i })))} className="rounded border border-border px-2 py-1 text-xs">{t('campaigns.wizardRemove')}</button>
                    </div>
                  </li>
                ))}
              </ol>
            )}
          </section>

          <div className="flex flex-wrap gap-2">
            <button type="button" onClick={() => setStep('basics')} className="btn btn-secondary">{t('common.previous')}</button>
            <button type="button" disabled={saving} onClick={() => void saveQuestions()} className="btn btn-primary">
              {saving ? t('common.loading') : t('common.next')}
            </button>
          </div>
        </div>
      )}

      {step === 'cvs' && campaignId && (
        <div className="space-y-6">
          <section className="rounded-lg border border-border bg-surface p-5 space-y-3">
            <h2 className="text-sm font-medium">{t('campaigns.bulkImport')}</h2>
            <p className="text-xs text-muted">{t('campaigns.bulkImportHint')}</p>
            <label
              className={`flex min-h-32 cursor-pointer flex-col items-center justify-center rounded-lg border-2 border-dashed border-border px-4 py-8 text-center text-sm text-muted hover:border-accent/40 ${uploading ? 'opacity-50' : ''}`}
              onDragOver={(e) => e.preventDefault()}
              onDrop={(e) => {
                e.preventDefault();
                if (e.dataTransfer.files.length) void uploadFiles(e.dataTransfer.files);
              }}
            >
              {uploading ? t('campaigns.cvUploading') : t('campaigns.bulkDrop')}
              <input
                type="file"
                accept="application/pdf,.pdf"
                multiple
                className="sr-only"
                disabled={uploading || !batchId}
                onChange={(e) => {
                  if (e.target.files?.length) void uploadFiles(e.target.files);
                  e.target.value = '';
                }}
              />
            </label>
          </section>

          {importItems.length > 0 && (
            <section className="overflow-x-auto rounded-lg border border-border">
              <h2 className="border-b border-border bg-surface-raised px-4 py-3 text-sm font-medium">
                {t('campaigns.importStatus')}
              </h2>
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
                  {importItems.map((item) => (
                    <tr key={item.id} className="border-t border-border-subtle align-top">
                      <td className="px-4 py-3 text-xs break-words">{item.original_filename ?? '—'}</td>
                      <td className="min-w-0 px-4 py-3">
                        {editItem?.id === item.id ? (
                          <div className="space-y-1.5">
                            <input className={inputClass} value={editEmail} onChange={(e) => setEditEmail(e.target.value)} placeholder="Email" />
                            <input className={inputClass} value={editName} onChange={(e) => setEditName(e.target.value)} placeholder="Full name" />
                            <input className={inputClass} value={editPhone} onChange={(e) => setEditPhone(e.target.value)} placeholder="Phone" />
                            <div className="flex gap-1.5 pt-0.5">
                              <button
                                type="button"
                                disabled={savingItemId === item.id}
                                className="btn btn-primary btn-sm"
                                onClick={() => void saveImportDraft(item)}
                              >
                                {savingItemId === item.id ? t('common.loading') : t('common.save')}
                              </button>
                              <button
                                type="button"
                                className="btn btn-secondary btn-sm"
                                onClick={() => setEditItem(null)}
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
                              <div className="mt-1 break-words text-muted">{item.extracted_skills.slice(0, 5).join(', ')}</div>
                            )}
                            <CvProfilePreview
                              preview={item.structured_preview}
                              href={
                                campaignId
                                  ? `/campaigns/${campaignId}/imports/${item.id}`
                                  : '#'
                              }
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
                          {item.status !== 'confirmed' && (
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
                                    deletingItemId === item.id
                                      ? t('common.deleting')
                                      : t('common.delete'),
                                  destructive: true,
                                  disabled: deletingItemId === item.id,
                                  onSelect: () => void removeImportItem(item),
                                },
                              ]}
                            />
                          )}
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </section>
          )}

          <button
            type="button"
            onClick={() => router.push(`/campaigns/${campaignId}`)}
            className="btn btn-primary"
          >
            {t('campaigns.wizardFinish')}
          </button>
        </div>
      )}
    </div>
  );
}
