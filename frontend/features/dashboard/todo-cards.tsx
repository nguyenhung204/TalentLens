'use client';

import Link from 'next/link';
import { CheckCircle } from '@phosphor-icons/react';
import { Card } from '@/components/ui/card';
import { useI18n } from '@/lib/i18n';
import type { HrStats } from '@/features/hr-views/types';

interface TodoCard {
  key: 'invites' | 'mail' | 'reports' | 'cv';
  count: number;
  href: string | null;
}

/** Deep link per card; each target list shows the same total (stats invariant I3). */
export function todoCards(todo: HrStats['todo'], campaignId: string): TodoCard[] {
  const scope = campaignId ? `&campaign=${encodeURIComponent(campaignId)}` : '';
  const firstImport = todo.cv_import_by_campaign[0];
  return [
    { key: 'invites', count: todo.invites_expiring_48h, href: `/invitations?invite=expiring${scope}` },
    { key: 'mail', count: todo.mail_problems, href: `/mail?status=problem${scope}` },
    { key: 'reports', count: todo.reports_undecided, href: `/reports?decision=none${scope}` },
    {
      key: 'cv',
      count: todo.cv_import_attention,
      href: firstImport ? `/jobs/${encodeURIComponent(firstImport.campaign_id)}/imports` : null,
    },
  ];
}

/** "What needs me today": four counts in urgency order, zero cards are muted and unlinked. */
export function TodoCards({ todo, campaignId }: { todo: HrStats['todo']; campaignId: string }) {
  const { t } = useI18n();
  return (
    <section className="grid grid-cols-4 gap-3" aria-label={t('hrViews.dash.todo')}>
      {todoCards(todo, campaignId).map((card) => {
        const done = card.count === 0;
        return (
          <Card key={card.key} className={done ? 'opacity-60' : undefined} data-todo={card.key}>
            <div className="flex items-start justify-between gap-2">
              <p className="text-[12px] font-medium text-muted">{t(`hrViews.dash.todo.${card.key}`)}</p>
              {done && <CheckCircle size={18} className="text-success" aria-label={t('hrViews.dash.todo.clear')} />}
            </div>
            <p className="mt-2 text-3xl font-semibold tabular-nums text-foreground">{card.count}</p>
            {!done && card.key === 'cv' && todo.cv_import_by_campaign.length > 0 ? (
              <ul className="mt-2 space-y-0.5 text-[12px]">
                {todo.cv_import_by_campaign.slice(0, 3).map((c) => (
                  <li key={c.campaign_id} className="flex justify-between gap-2">
                    <Link
                      href={`/jobs/${encodeURIComponent(c.campaign_id)}/imports`}
                      className="min-w-0 truncate font-medium text-accent hover:underline"
                      title={c.title}
                    >
                      {c.title}
                    </Link>
                    <span className="shrink-0 tabular-nums text-muted">{c.count}</span>
                  </li>
                ))}
              </ul>
            ) : !done && card.href ? (
              <Link href={card.href} className="mt-2 inline-flex text-[12px] font-medium text-accent hover:underline">
                {t('hrViews.dash.view')}
              </Link>
            ) : null}
          </Card>
        );
      })}
    </section>
  );
}
