'use client';

import { useEffect, useState } from 'react';
import { useSearchParams } from 'next/navigation';
import { useQuery } from '@tanstack/react-query';
import { parseListUrl } from '@/lib/hr-list-params';
import { previewBulkAudience } from './api';
import { BULK_MAX_RECIPIENTS, type BulkMode, type BulkRecipient, type BulkScope } from './types';

export const BULK_SEARCH_DEBOUNCE_MS = 300;

/** Under `['hr']`, so the usual HR invalidation after a send refreshes it too. */
export const bulkAudienceKey = (org: string, campaignId: string, scope: BulkScope, q: string) =>
  ['hr', 'bulk-audience', org, campaignId, scope, q] as const;

/**
 * Recipient step state of the bulk drawer: campaign (defaults to `?campaign=`),
 * scope, debounced search, the server audience preview and, in hand-picked
 * mode, the selected invites (kept across picker pages, capped at 500).
 * Everything resets each time the drawer opens.
 */
export function useBulkAudience(orgId: string | null | undefined, open: boolean) {
  const searchParams = useSearchParams();
  const urlCampaign = parseListUrl(searchParams).campaign;

  const [campaignId, setCampaignState] = useState(urlCampaign);
  const [scope, setScopeState] = useState<BulkScope>('not_mailed');
  const [search, setSearch] = useState('');
  const [q, setQ] = useState('');
  const [mode, setMode] = useState<BulkMode>('filter');
  const [selected, setSelected] = useState<Map<string, BulkRecipient>>(() => new Map());
  const [wasOpen, setWasOpen] = useState(open);

  if (open !== wasOpen) {
    setWasOpen(open);
    if (open) {
      setCampaignState(urlCampaign);
      setScopeState('not_mailed');
      setSearch('');
      setQ('');
      setMode('filter');
      setSelected(new Map());
    }
  }

  useEffect(() => {
    const trimmed = search.trim();
    if (trimmed === q) return;
    const timer = window.setTimeout(() => setQ(trimmed), BULK_SEARCH_DEBOUNCE_MS);
    return () => window.clearTimeout(timer);
  }, [search, q]);

  const audienceQuery = useQuery({
    queryKey: bulkAudienceKey(orgId ?? '', campaignId, scope, q),
    queryFn: () =>
      previewBulkAudience({ organization_id: orgId as string, campaign_id: campaignId, mailed: scope, q }),
    enabled: open && Boolean(orgId) && Boolean(campaignId),
  });

  function setCampaign(next: string) {
    setCampaignState(next);
    setSelected(new Map());
  }

  function setScope(next: BulkScope) {
    setScopeState(next);
    setSelected(new Map());
  }

  function toggle(recipient: BulkRecipient) {
    setSelected((prev) => {
      const next = new Map(prev);
      if (next.has(recipient.invite_id)) next.delete(recipient.invite_id);
      else if (next.size < BULK_MAX_RECIPIENTS) next.set(recipient.invite_id, recipient);
      return next;
    });
  }

  const eligible = audienceQuery.data?.eligible ?? 0;
  const recipientCount = mode === 'filter' ? eligible : selected.size;
  const overCap = mode === 'filter' && eligible > BULK_MAX_RECIPIENTS;

  return {
    campaignId,
    setCampaign,
    scope,
    setScope,
    search,
    setSearch,
    q,
    mode,
    setMode,
    selected,
    toggle,
    clearSelection: () => setSelected(new Map()),
    audienceQuery,
    audience: audienceQuery.data,
    recipientCount,
    overCap,
    canContinue:
      Boolean(campaignId) && recipientCount > 0 && !overCap && (mode === 'manual' || !audienceQuery.isFetching),
  };
}

export type BulkAudienceState = ReturnType<typeof useBulkAudience>;
