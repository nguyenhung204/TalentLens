'use client';

import Link from 'next/link';
import { ArrowRight } from '@phosphor-icons/react';
import { Card } from '@/components/ui/card';
import { Skeleton } from '@/components/ui/skeleton';
import { LevelBadge } from '@/components/admin/admin-ui';
import { buildStatusCards, type CardLevel } from '@/features/admin/status-cards';
import type { OpsStatus } from '@/features/admin/types';
import { useI18n } from '@/lib/i18n';
import { cn } from '@/lib/cn';

const LEVEL_BORDER: Record<CardLevel, string> = {
  ok: 'border-l-success',
  warn: 'border-l-warning',
  error: 'border-l-destructive',
  unknown: 'border-l-border',
};

/** Traffic-light health cards (skeleton while the first status poll runs). */
export function OverviewHealthSection({
  status,
  isLoading,
}: {
  status: OpsStatus | undefined;
  isLoading: boolean;
}) {
  const { t } = useI18n();
  if (!isLoading && !status) {
    return (
      <Card className="text-[13px] text-muted" data-testid="health-unavailable">
        {t('adminConsole.overview.healthUnavailable')}
      </Card>
    );
  }
  if (isLoading || !status) {
    return (
      <div className="grid grid-cols-2 gap-4 xl:grid-cols-4">
        {Array.from({ length: 8 }).map((_, i) => (
          <Card key={i} className="space-y-3">
            <Skeleton className="h-4 w-32" />
            <Skeleton className="h-3 w-full" />
          </Card>
        ))}
      </div>
    );
  }
  const cards = buildStatusCards(status);
  return (
    <div className="grid grid-cols-2 gap-4 xl:grid-cols-4">
      {cards.map((card) => {
        const body = (
          <Card
            data-testid={`status-card-${card.key}`}
            data-level={card.level}
            className={cn('h-full space-y-2 border-l-4', LEVEL_BORDER[card.level])}
          >
            <div className="flex items-center justify-between gap-2">
              <h2 className="text-[14px] font-semibold text-foreground">{t(card.titleKey)}</h2>
              <LevelBadge level={card.level} />
            </div>
            <p className="text-[13px] text-foreground">{t(card.summaryKey, card.summaryParams)}</p>
            {card.hintKey && <p className="text-[12px] text-muted">{t(card.hintKey)}</p>}
            {card.href && (
              <p className="flex items-center gap-1 text-[12px] font-medium text-accent">
                {t('admin.common.viewDetail')} <ArrowRight size={12} aria-hidden="true" />
              </p>
            )}
          </Card>
        );
        return card.href ? (
          <Link key={card.key} href={card.href} className="block rounded-lg focus-visible:outline-2">
            {body}
          </Link>
        ) : (
          <div key={card.key}>{body}</div>
        );
      })}
    </div>
  );
}
