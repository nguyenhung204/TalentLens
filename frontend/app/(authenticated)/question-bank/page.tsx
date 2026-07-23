'use client';

import { useCallback, useEffect, useState } from 'react';
import { AdminGuard } from '@/components/admin-guard';
import { useI18n } from '@/lib/i18n';
import { apiFetch } from '@/lib/api-client';

interface QuestionBankItem {
  id: string;
  question_text_en: string;
  question_text_vi: string | null;
  expected_answer_en: string | null;
  expected_answer_vi: string | null;
  tags: string[];
  category: string | null;
  difficulty: string | null;
  scope: string;
}

export default function QuestionBankPage() {
  const { t } = useI18n();

  const [items, setItems] = useState<QuestionBankItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [search, setSearch] = useState('');
  const [category, setCategory] = useState('');
  const [difficulty, setDifficulty] = useState('');

  const [showForm, setShowForm] = useState(false);
  const [questionEn, setQuestionEn] = useState('');
  const [questionVi, setQuestionVi] = useState('');
  const [answerEn, setAnswerEn] = useState('');
  const [answerVi, setAnswerVi] = useState('');
  const [tags, setTags] = useState('');
  const [formCategory, setFormCategory] = useState('');
  const [formDifficulty, setFormDifficulty] = useState('');
  const [saving, setSaving] = useState(false);

  const loadItems = useCallback(async () => {
    setLoading(true);
    try {
      const params = new URLSearchParams({ scope: 'system' });
      if (search.trim()) params.set('search', search.trim());
      if (category) params.set('category', category);
      if (difficulty) params.set('difficulty', difficulty);
      const res = await apiFetch(`/question-bank?${params.toString()}`);
      if (!res.ok) throw new Error('Failed to load question bank');
      setItems(await res.json());
      setError(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Failed to load');
    } finally {
      setLoading(false);
    }
  }, [search, category, difficulty]);

  useEffect(() => {
    void loadItems();
  }, [loadItems]);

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
      await loadItems();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to create');
    } finally {
      setSaving(false);
    }
  }

  const inputClass = 'field-control';

  const categories = [...new Set(items.map((i) => i.category).filter(Boolean))] as string[];
  const difficulties = [...new Set(items.map((i) => i.difficulty).filter(Boolean))] as string[];

  return (
    <AdminGuard>
      <div className="mx-auto max-w-5xl space-y-6">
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

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
          <input
            type="search"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder={t('questionBank.search')}
            className={inputClass}
          />
          <select value={category} onChange={(e) => setCategory(e.target.value)} className={inputClass}>
            <option value="">{t('questionBank.category')}</option>
            {categories.map((c) => (
              <option key={c} value={c}>
                {c}
              </option>
            ))}
          </select>
          <select value={difficulty} onChange={(e) => setDifficulty(e.target.value)} className={inputClass}>
            <option value="">{t('questionBank.difficulty')}</option>
            {difficulties.map((d) => (
              <option key={d} value={d}>
                {d}
              </option>
            ))}
          </select>
        </div>

        {error && (
          <p role="alert" className="text-sm text-destructive">
            {error}
          </p>
        )}

        {showForm && (
          <form onSubmit={handleCreate} className="rounded-lg border border-border bg-surface p-5 space-y-4">
            <h2 className="text-sm font-medium uppercase tracking-wide text-muted">
              {t('questionBank.create')} — {t('questionBank.scopeSystem')}
            </h2>
            <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
              <textarea id="q-en" value={questionEn} onChange={(e) => setQuestionEn(e.target.value)} required rows={2} className={`${inputClass} resize-y`} placeholder="Question (EN)" />
              <textarea id="q-vi" value={questionVi} onChange={(e) => setQuestionVi(e.target.value)} rows={2} className={`${inputClass} resize-y`} placeholder="Question (VI)" />
              <textarea id="a-en" value={answerEn} onChange={(e) => setAnswerEn(e.target.value)} rows={3} className={`${inputClass} resize-y`} placeholder="Expected answer (EN)" />
              <textarea id="a-vi" value={answerVi} onChange={(e) => setAnswerVi(e.target.value)} rows={3} className={`${inputClass} resize-y`} placeholder="Expected answer (VI)" />
            </div>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
              <input type="text" value={tags} onChange={(e) => setTags(e.target.value)} placeholder="Tags (comma-separated)" className={inputClass} />
              <input type="text" value={formCategory} onChange={(e) => setFormCategory(e.target.value)} placeholder={t('questionBank.category')} className={inputClass} />
              <input type="text" value={formDifficulty} onChange={(e) => setFormDifficulty(e.target.value)} placeholder={t('questionBank.difficulty')} className={inputClass} />
            </div>
            <div className="flex gap-2">
              <button type="submit" disabled={saving || !questionEn.trim()} className="rounded-md bg-accent px-3.5 py-2 text-sm font-medium text-white disabled:opacity-50">
                {saving ? t('common.loading') : t('common.save')}
              </button>
              <button type="button" onClick={() => setShowForm(false)} className="rounded-md border border-border px-3.5 py-2 text-sm">
                {t('common.cancel')}
              </button>
            </div>
          </form>
        )}

        {loading ? (
          <div className="h-32 animate-pulse rounded-lg bg-foreground/5" />
        ) : items.length === 0 ? (
          <p className="text-sm text-muted">{t('questionBank.empty')}</p>
        ) : (
          <div className="space-y-3">
            {items.map((item) => (
              <div key={item.id} className="rounded-lg border border-border bg-surface p-5">
                <div className="flex flex-wrap gap-2 text-xs text-muted mb-2">
                  {item.category && <span className="rounded-full border border-border px-2 py-0.5">{item.category}</span>}
                  {item.difficulty && <span className="rounded-full border border-border px-2 py-0.5">{item.difficulty}</span>}
                </div>
                <p className="text-sm font-medium text-foreground">{item.question_text_en}</p>
                {item.question_text_vi && <p className="text-sm text-muted mt-1">{item.question_text_vi}</p>}
                {item.tags?.length > 0 && (
                  <div className="mt-2 flex flex-wrap gap-1.5">
                    {item.tags.map((tag) => (
                      <span key={tag} className="rounded-full border border-border bg-muted/10 px-2 py-0.5 text-xs text-muted">
                        {tag}
                      </span>
                    ))}
                  </div>
                )}
              </div>
            ))}
          </div>
        )}
      </div>
    </AdminGuard>
  );
}
