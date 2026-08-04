'use client';

import { useState } from 'react';
import { AdminGuard } from '@/components/admin-guard';
import { QuestionBankBrowser } from '@/components/question-bank-browser';
import { useI18n } from '@/lib/i18n';
import { apiFetch } from '@/lib/api-client';

export default function QuestionBankPage() {
  const { t } = useI18n();

  const [error, setError] = useState<string | null>(null);
  const [showForm, setShowForm] = useState(false);
  const [questionEn, setQuestionEn] = useState('');
  const [questionVi, setQuestionVi] = useState('');
  const [answerEn, setAnswerEn] = useState('');
  const [answerVi, setAnswerVi] = useState('');
  const [tags, setTags] = useState('');
  const [formCategory, setFormCategory] = useState('');
  const [formDifficulty, setFormDifficulty] = useState('');
  const [saving, setSaving] = useState(false);
  const [reloadKey, setReloadKey] = useState(0);

  async function handleCreate(e: React.FormEvent) {
    e.preventDefault();
    setSaving(true);
    setError(null);
    try {
      const res = await apiFetch('/question-bank', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          scope: 'system',
          question_text_en: questionEn,
          question_text_vi: questionVi || undefined,
          expected_answer_en: answerEn || undefined,
          expected_answer_vi: answerVi || undefined,
          tags: tags
            .split(',')
            .map((s) => s.trim())
            .filter(Boolean),
          category: formCategory || undefined,
          difficulty: formDifficulty || undefined,
        }),
      });
      if (!res.ok) {
        const body = await res.json().catch(() => ({}));
        throw new Error(body.message || 'Failed to create question');
      }
      setQuestionEn('');
      setQuestionVi('');
      setAnswerEn('');
      setAnswerVi('');
      setTags('');
      setFormCategory('');
      setFormDifficulty('');
      setShowForm(false);
      setReloadKey((k) => k + 1);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to create');
    } finally {
      setSaving(false);
    }
  }

  const inputClass = 'field-control';

  return (
    <AdminGuard>
      <div className="space-y-6">
        <div className="flex items-center justify-between gap-4">
          <div>
            <h1 className="text-lg font-semibold text-foreground">
              {t('questionBank.title')}
            </h1>
            <p className="mt-1 text-sm text-muted">{t('questionBank.adminOnly')}</p>
          </div>
          <button
            type="button"
            onClick={() => setShowForm((v) => !v)}
            className="rounded-md bg-accent px-3.5 py-2 text-sm font-medium text-white hover:bg-accent-hover transition-colors"
          >
            {t('questionBank.create')}
          </button>
        </div>

        {error && (
          <p role="alert" className="text-sm text-destructive">
            {error}
          </p>
        )}

        {showForm && (
          <form
            onSubmit={handleCreate}
            className="rounded-lg border border-border bg-surface p-5 space-y-4"
          >
            <h2 className="text-sm font-medium uppercase tracking-wide text-muted">
              {t('questionBank.create')} — {t('questionBank.scopeSystem')}
            </h2>
            <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
              <textarea
                id="q-en"
                value={questionEn}
                onChange={(e) => setQuestionEn(e.target.value)}
                required
                rows={2}
                className={`${inputClass} resize-y`}
                placeholder={t('questionBank.questionEnPlaceholder')}
              />
              <textarea
                id="q-vi"
                value={questionVi}
                onChange={(e) => setQuestionVi(e.target.value)}
                rows={2}
                className={`${inputClass} resize-y`}
                placeholder={t('questionBank.questionViPlaceholder')}
              />
              <textarea
                id="a-en"
                value={answerEn}
                onChange={(e) => setAnswerEn(e.target.value)}
                rows={3}
                className={`${inputClass} resize-y`}
                placeholder={t('questionBank.answerEnPlaceholder')}
              />
              <textarea
                id="a-vi"
                value={answerVi}
                onChange={(e) => setAnswerVi(e.target.value)}
                rows={3}
                className={`${inputClass} resize-y`}
                placeholder={t('questionBank.answerViPlaceholder')}
              />
            </div>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
              <input
                type="text"
                value={tags}
                onChange={(e) => setTags(e.target.value)}
                placeholder={t('questionBank.tagsPlaceholder')}
                className={inputClass}
              />
              <input
                type="text"
                value={formCategory}
                onChange={(e) => setFormCategory(e.target.value)}
                placeholder={t('questionBank.category')}
                className={inputClass}
              />
              <input
                type="text"
                value={formDifficulty}
                onChange={(e) => setFormDifficulty(e.target.value)}
                placeholder={t('questionBank.difficulty')}
                className={inputClass}
              />
            </div>
            <div className="flex gap-2">
              <button
                type="submit"
                disabled={saving || !questionEn.trim()}
                className="rounded-md bg-accent px-3.5 py-2 text-sm font-medium text-white disabled:opacity-50"
              >
                {saving ? t('common.loading') : t('common.save')}
              </button>
              <button
                type="button"
                onClick={() => setShowForm(false)}
                className="rounded-md border border-border px-3.5 py-2 text-sm"
              >
                {t('common.cancel')}
              </button>
            </div>
          </form>
        )}

        <section className="rounded-lg border border-border bg-surface p-5">
          <h2 className="mb-4 text-sm font-medium uppercase tracking-wide text-muted">
            {t('questionBank.browseTitle')}
          </h2>
          <QuestionBankBrowser
            key={reloadKey}
            maxHeightClassName="max-h-[36rem]"
          />
        </section>
      </div>
    </AdminGuard>
  );
}
