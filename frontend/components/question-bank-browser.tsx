'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import { CaretLeft, CaretRight } from '@phosphor-icons/react';
import { apiFetch } from '@/lib/api-client';
import { useI18n } from '@/lib/i18n';
import {
  DIFFICULTIES,
  HR_GROUPS,
  buildQuestionBankQuery,
  extractHrGroup,
  type QuestionBankFacets,
  type QuestionBankItem,
  type QuestionBankListResponse,
} from '@/lib/question-bank';

const PAGE_SIZE = 40;
const SEARCH_DEBOUNCE_MS = 300;

export interface QuestionBankBrowserProps {
  /** When set, rows become selectable (campaign pick). */
  selectedIds?: ReadonlySet<string>;
  onToggle?: (item: QuestionBankItem) => void;
  language?: 'en' | 'vi';
  /** Dense list height for embedded campaign panels. Pass '' for full-page (no inner scroll box). */
  maxHeightClassName?: string;
  pageSize?: number;
  /** Prefill hr-group filter (e.g. from JD recommend reason.jdGroups). */
  initialHrGroup?: string;
  /**
   * Show the non-selected language as a muted secondary line under each
   * question. Campaign contexts have a single fixed interview language, so
   * this defaults to false there; the system-wide question-bank admin view
   * opts in to see both languages at a glance.
   */
  bilingual?: boolean;
}

function hrGroupLabelKey(group: string): string {
  return `questionBank.hrGroup.${group}`;
}

function difficultyLabelKey(level: string): string {
  return `questionBank.difficulty.${level}`;
}

export function QuestionBankBrowser({
  selectedIds,
  onToggle,
  language = 'en',
  maxHeightClassName = 'max-h-[28rem]',
  pageSize = PAGE_SIZE,
  initialHrGroup = '',
  bilingual = false,
}: QuestionBankBrowserProps) {
  const { t } = useI18n();
  const pickMode = Boolean(onToggle);

  const [searchInput, setSearchInput] = useState('');
  const [search, setSearch] = useState('');
  const [hrGroup, setHrGroup] = useState(initialHrGroup);
  const [category, setCategory] = useState('');
  const [difficulty, setDifficulty] = useState('');
  const [page, setPage] = useState(1);
  const [items, setItems] = useState<QuestionBankItem[]>([]);
  const [total, setTotal] = useState(0);
  const [totalPages, setTotalPages] = useState(1);
  const [facets, setFacets] = useState<QuestionBankFacets>({
    categories: [],
    difficulties: [],
    hr_groups: [],
  });
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!initialHrGroup) return;
    setHrGroup((prev) => (prev ? prev : initialHrGroup));
    setPage(1);
  }, [initialHrGroup]);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      setSearch(searchInput);
      setPage(1);
    }, SEARCH_DEBOUNCE_MS);
    return () => window.clearTimeout(timer);
  }, [searchInput]);

  const loadFacets = useCallback(async () => {
    const qs = new URLSearchParams({ scope: 'system' });
    if (hrGroup) qs.set('hr_group', hrGroup);
    const res = await apiFetch(`/question-bank/facets?${qs.toString()}`);
    if (!res.ok) return;
    setFacets((await res.json()) as QuestionBankFacets);
  }, [hrGroup]);

  useEffect(() => {
    if (
      category &&
      facets.categories.length > 0 &&
      !facets.categories.includes(category)
    ) {
      setCategory('');
      setPage(1);
    }
  }, [facets.categories, category]);

  const loadItems = useCallback(async () => {
    setLoading(true);
    try {
      const query = buildQuestionBankQuery({
        scope: 'system',
        search,
        category,
        difficulty,
        hrGroup: hrGroup || undefined,
        page,
        pageSize,
      });
      const res = await apiFetch(`/question-bank?${query}`);
      if (!res.ok) throw new Error('Failed to load question bank');
      const data = (await res.json()) as QuestionBankListResponse;
      setItems(data.items ?? []);
      setTotal(data.total ?? 0);
      setTotalPages(data.totalPages ?? 1);
      setError(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Failed to load');
      setItems([]);
      setTotal(0);
    } finally {
      setLoading(false);
    }
  }, [search, category, difficulty, hrGroup, page, pageSize]);

  useEffect(() => {
    void loadFacets();
  }, [loadFacets]);

  useEffect(() => {
    void loadItems();
  }, [loadItems]);

  const hrGroupOptions = useMemo(() => {
    const known = new Set<string>(HR_GROUPS);
    for (const g of facets.hr_groups ?? []) known.add(g);
    return [...known];
  }, [facets.hr_groups]);

  const difficultyOptions = useMemo(() => {
    const fromApi = facets.difficulties?.length
      ? facets.difficulties
      : [...DIFFICULTIES];
    return fromApi;
  }, [facets.difficulties]);

  const firstRow = total === 0 ? 0 : (page - 1) * pageSize + 1;
  const lastRow = Math.min(page * pageSize, total);

  function clearFilters() {
    setSearchInput('');
    setSearch('');
    setHrGroup('');
    setCategory('');
    setDifficulty('');
    setPage(1);
  }

  const hasFilters = Boolean(search || hrGroup || category || difficulty);

  return (
    <div className="space-y-4">
      <div className="space-y-3">
        <div
          className="flex flex-wrap gap-1.5"
          role="group"
          aria-label={t('questionBank.hrGroup')}
        >
          <button
            type="button"
            onClick={() => {
              setHrGroup('');
              setPage(1);
            }}
            className={`rounded-md border px-2.5 py-1.5 text-xs font-medium transition-colors ${
              !hrGroup
                ? 'border-accent/30 bg-accent/10 text-accent'
                : 'border-border text-muted hover:bg-surface-raised hover:text-foreground'
            }`}
          >
            {t('questionBank.hrGroupAll')}
          </button>
          {hrGroupOptions.map((group) => (
            <button
              key={group}
              type="button"
              onClick={() => {
                setHrGroup(group === hrGroup ? '' : group);
                setPage(1);
              }}
              className={`rounded-md border px-2.5 py-1.5 text-xs font-medium transition-colors ${
                hrGroup === group
                  ? 'border-accent/30 bg-accent/10 text-accent'
                  : 'border-border text-muted hover:bg-surface-raised hover:text-foreground'
              }`}
            >
              {t(hrGroupLabelKey(group))}
            </button>
          ))}
        </div>

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
          <input
            type="search"
            value={searchInput}
            onChange={(e) => setSearchInput(e.target.value)}
            placeholder={t('questionBank.search')}
            className="field-control"
            aria-label={t('questionBank.search')}
          />
          <select
            value={category}
            onChange={(e) => {
              setCategory(e.target.value);
              setPage(1);
            }}
            className="field-control"
            aria-label={t('questionBank.category')}
          >
            <option value="">{t('questionBank.categoryAll')}</option>
            {facets.categories.map((c) => (
              <option key={c} value={c}>
                {c}
              </option>
            ))}
          </select>
          <select
            value={difficulty}
            onChange={(e) => {
              setDifficulty(e.target.value);
              setPage(1);
            }}
            className="field-control"
            aria-label={t('questionBank.difficulty')}
          >
            <option value="">{t('questionBank.difficultyAll')}</option>
            {difficultyOptions.map((d) => (
              <option key={d} value={d}>
                {t(difficultyLabelKey(d))}
              </option>
            ))}
          </select>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2">
          <p className="text-xs text-muted tabular-nums">
            {loading
              ? t('common.loading')
              : t('table.showing', { from: firstRow, to: lastRow, count: total })}
          </p>
          {hasFilters && (
            <button
              type="button"
              onClick={clearFilters}
              className="text-xs font-medium text-muted hover:text-accent"
            >
              {t('questionBank.clearFilters')}
            </button>
          )}
        </div>
      </div>

      {error && (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      )}

      {loading ? (
        <div className="h-40 animate-pulse rounded-lg bg-foreground/5" />
      ) : items.length === 0 ? (
        <p className="text-sm text-muted">{t('questionBank.emptyFiltered')}</p>
      ) : (
        <div
          className={`rounded-lg border border-border ${maxHeightClassName ? `overflow-y-auto ${maxHeightClassName}` : ''}`}
        >
          <ul className="divide-y divide-border-subtle">
            {items.map((item) => {
              const group = extractHrGroup(item.tags);
              const checked = selectedIds?.has(item.id) ?? false;
              const text =
                language === 'vi'
                  ? item.question_text_vi || item.question_text_en
                  : item.question_text_en;
              const secondary = bilingual
                ? language === 'vi'
                  ? item.question_text_en !== text
                    ? item.question_text_en
                    : null
                  : item.question_text_vi
                : null;

              const row = (
                <>
                  {pickMode && (
                    <input
                      type="checkbox"
                      checked={checked}
                      onChange={() => onToggle?.(item)}
                      className="mt-0.5 shrink-0"
                      aria-label={t('questionBank.addToCampaign')}
                    />
                  )}
                  <div className="min-w-0 flex-1">
                    <div className="mb-1 flex flex-wrap gap-1.5">
                      {group && (
                        <span className="rounded-full border border-accent/20 bg-accent/8 px-2 py-0.5 text-[11px] font-medium text-accent">
                          {t(hrGroupLabelKey(group))}
                        </span>
                      )}
                      {item.category && (
                        <span className="rounded-full border border-border px-2 py-0.5 text-[11px] text-muted">
                          {item.category}
                        </span>
                      )}
                      {item.difficulty && (
                        <span className="rounded-full border border-border px-2 py-0.5 text-[11px] text-muted">
                          {t(difficultyLabelKey(item.difficulty))}
                        </span>
                      )}
                    </div>
                    <p className="text-sm font-medium text-foreground">{text}</p>
                    {secondary && (
                      <p className="mt-0.5 text-xs text-muted line-clamp-2">
                        {secondary}
                      </p>
                    )}
                  </div>
                </>
              );

              return pickMode ? (
                <li key={item.id}>
                  <label className="flex cursor-pointer gap-3 px-3 py-2.5 hover:bg-surface-raised/60">
                    {row}
                  </label>
                </li>
              ) : (
                <li key={item.id} className="flex gap-3 px-3 py-2.5">
                  {row}
                </li>
              );
            })}
          </ul>
        </div>
      )}

      {totalPages > 1 && (
        <div className="flex items-center justify-end gap-2">
          <button
            type="button"
            onClick={() => setPage((p) => Math.max(1, p - 1))}
            disabled={page <= 1 || loading}
            className="inline-flex items-center gap-1 rounded-md border border-border px-2.5 py-1.5 text-xs font-medium text-foreground transition-colors hover:bg-surface-raised disabled:cursor-not-allowed disabled:opacity-40"
          >
            <CaretLeft size={12} weight="bold" />
            {t('table.previous')}
          </button>
          <span className="text-xs text-muted tabular-nums">
            {t('table.pageOf', { page, total: totalPages })}
          </span>
          <button
            type="button"
            onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
            disabled={page >= totalPages || loading}
            className="inline-flex items-center gap-1 rounded-md border border-border px-2.5 py-1.5 text-xs font-medium text-foreground transition-colors hover:bg-surface-raised disabled:cursor-not-allowed disabled:opacity-40"
          >
            {t('table.next')}
            <CaretRight size={12} weight="bold" />
          </button>
        </div>
      )}
    </div>
  );
}
