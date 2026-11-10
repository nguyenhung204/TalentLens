'use client';

import { useEffect, useRef, useState, type ReactNode } from 'react';
import { ListBullets, MagnifyingGlass, SquaresFour } from '@phosphor-icons/react';
import { useI18n } from '@/lib/i18n';
import type { ListUrlState, UrlPatch } from '@/lib/hr-list-params';
import type { SetUrlOptions } from '@/hooks/use-list-url-state';
import { CampaignFilter } from './campaign-filter';

export const SEARCH_DEBOUNCE_MS = 300;

interface ListToolbarProps {
  state: ListUrlState;
  set: (patch: UrlPatch, options?: SetUrlOptions) => void;
  /** Sort keys offered in the select; omit to hide it. */
  sorts?: readonly string[];
  /** Shows the list/grouped switch. */
  groupable?: boolean;
  searchPlaceholder?: string;
  /** Page-specific filters (chips, selects). */
  children?: ReactNode;
}

/**
 * Server-side list toolbar: campaign, debounced search, page filters, sort
 * and the list/grouped switch. Every change goes through the URL.
 */
export function ListToolbar({ state, set, sorts, groupable, searchPlaceholder, children }: ListToolbarProps) {
  const { t } = useI18n();
  const [q, setQ] = useState(state.q);
  const lastSent = useRef(state.q);

  // Back/forward or "clear filters" changed q outside the input.
  useEffect(() => {
    if (state.q !== lastSent.current) {
      lastSent.current = state.q;
      setQ(state.q);
    }
  }, [state.q]);

  useEffect(() => {
    const trimmed = q.trim();
    if (trimmed === lastSent.current) return;
    const timer = window.setTimeout(() => {
      lastSent.current = trimmed;
      set({ q: trimmed }, { replace: true });
    }, SEARCH_DEBOUNCE_MS);
    return () => window.clearTimeout(timer);
  }, [q, set]);

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        <CampaignFilter value={state.campaign} onChange={(campaign) => set({ campaign, view: null })} />
        <div className="relative w-64 max-w-full">
          <MagnifyingGlass size={15} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-muted" />
          <input
            type="search"
            value={q}
            maxLength={100}
            onChange={(e) => setQ(e.target.value)}
            placeholder={searchPlaceholder ?? t('hrViews.list.search')}
            aria-label={searchPlaceholder ?? t('hrViews.list.search')}
            className="field-control w-full pl-9"
          />
        </div>
        {sorts && sorts.length > 1 && (
          <select
            value={state.sort}
            onChange={(e) => set({ sort: e.target.value })}
            aria-label={t('hrViews.list.sort')}
            className="field-control w-44"
          >
            {sorts.map((key) => (
              <option key={key} value={key}>{t(`hrViews.list.sort.${key}`)}</option>
            ))}
          </select>
        )}
        {groupable && !state.campaign && (
          <div className="ml-auto flex rounded-md border border-border p-0.5" role="group" aria-label={t('hrViews.list.view')}>
            {(['group', 'list'] as const).map((view) => (
              <button
                key={view}
                type="button"
                aria-pressed={state.view === view}
                onClick={() => set({ view })}
                className={`inline-flex items-center gap-1.5 rounded px-2.5 py-1 text-[12px] font-medium ${
                  state.view === view ? 'bg-surface-raised text-foreground' : 'text-muted hover:text-foreground'
                }`}
              >
                {view === 'group' ? <SquaresFour size={13} /> : <ListBullets size={13} />}
                {t(`hrViews.list.view.${view}`)}
              </button>
            ))}
          </div>
        )}
      </div>
      {children && <div className="flex flex-wrap items-center gap-3">{children}</div>}
    </div>
  );
}
