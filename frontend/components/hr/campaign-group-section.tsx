'use client';

import { useState, type ReactNode } from 'react';
import { CaretDown, CaretRight } from '@phosphor-icons/react';
import { useI18n } from '@/lib/i18n';
import { Badge } from '@/components/ui/badge';
import { statusBadgeVariant, statusLabel } from '@/features/campaigns/status';
import type { CampaignGroup } from '@/features/hr-views/types';

export type GroupTableRenderer = (campaignId: string, page: number, onPageChange: (page: number) => void) => ReactNode;

interface CampaignGroupSectionProps {
  group: CampaignGroup;
  defaultOpen: boolean;
  onOnlyThis: (campaignId: string) => void;
  renderTable: GroupTableRenderer;
}

/** One campaign in the grouped view; open state and page stay local (not on the URL). */
export function CampaignGroupSection({ group, defaultOpen, onOnlyThis, renderTable }: CampaignGroupSectionProps) {
  const { t } = useI18n();
  const [open, setOpen] = useState(defaultOpen);
  const [page, setPage] = useState(1);

  return (
    <section className="rounded-lg border border-border bg-surface" aria-label={group.title}>
      <header className="flex flex-wrap items-center gap-3 px-4 py-3">
        <button
          type="button"
          aria-expanded={open}
          onClick={() => setOpen((v) => !v)}
          className="flex min-w-0 flex-1 items-center gap-2 text-left"
        >
          {open ? <CaretDown size={13} className="shrink-0 text-muted" /> : <CaretRight size={13} className="shrink-0 text-muted" />}
          <span className="truncate text-[14px] font-semibold text-foreground" title={group.title}>{group.title}</span>
          <Badge variant={statusBadgeVariant(group.status)}>{statusLabel(t, group.status)}</Badge>
          <span className="shrink-0 text-[12px] tabular-nums text-muted">
            {t('hrViews.list.groupCount', { matching: group.matching, total: group.total })}
          </span>
        </button>
        <button
          type="button"
          onClick={() => onOnlyThis(group.campaign_id)}
          className="shrink-0 text-[12px] font-medium text-accent hover:underline"
        >
          {t('hrViews.list.onlyThisCampaign')}
        </button>
      </header>
      {open && <div className="border-t border-border px-2 pb-2">{renderTable(group.campaign_id, page, setPage)}</div>}
    </section>
  );
}
