'use client';

import Link from 'next/link';
import { useQuery } from '@tanstack/react-query';
import { ArrowsClockwise, ArrowRight } from '@phosphor-icons/react';
import { Card } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { ErrorBanner, LevelBadge, PageHeader, formatDateTime } from '@/components/admin/admin-ui';
import { getOpsStatus } from '@/features/admin/api';
import { buildStatusCards, type CardLevel } from '@/features/admin/status-cards';
import { useI18n } from '@/lib/i18n';
import { cn } from '@/lib/cn';

const STATUS_REFRESH_MS = 15_000;

const LEVEL_BORDER: Record<CardLevel, string> = {
  ok: 'border-l-success',
  warn: 'border-l-warning',
  error: 'border-l-destructive',
  unknown: 'border-l-border',
};

export default function AdminSystemPage() {
  const { t, locale } = useI18n();
  const { data, error, isLoading, isFetching, refetch } = useQuery({
    queryKey: ['admin', 'ops-status'],
    queryFn: getOpsStatus,
    refetchInterval: STATUS_REFRESH_MS,
  });
  const cards = data ? buildStatusCards(data) : [];

  return (
    <div>
      <PageHeader
        title={t('admin.system.title')}
        subtitle={t('admin.system.subtitle')}
        actions={
          <>
            {data && (
              <span className="text-[12px] text-muted">
                {t('admin.system.updatedAt', { time: formatDateTime(data.collectedAt, locale) })}
              </span>
            )}
            <Button size="sm" variant="secondary" loading={isFetching} onClick={() => void refetch()}>
              <ArrowsClockwise size={14} aria-hidden="true" /> {t('admin.common.refresh')}
            </Button>
          </>
        }
      />

      {error && <ErrorBanner message={t('admin.system.loadError')} onRetry={() => void refetch()} />}

      {isLoading ? (
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
          {Array.from({ length: 8 }).map((_, i) => (
            <Card key={i} className="space-y-3">
              <Skeleton className="h-4 w-32" />
              <Skeleton className="h-3 w-full" />
            </Card>
          ))}
        </div>
      ) : (
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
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
      )}

      {data && data.kafka.groups.length > 0 && (
        <Card className="mt-6">
          <h2 className="mb-3 text-[14px] font-semibold">{t('admin.system.kafkaGroups')}</h2>
          <div className="overflow-x-auto">
            <table className="w-full text-left text-[13px]">
              <thead className="text-[11px] uppercase text-muted">
                <tr>
                  <th className="py-1.5 pr-4">{t('admin.system.group')}</th>
                  <th className="py-1.5 pr-4 text-right">{t('admin.system.lag')}</th>
                  <th className="py-1.5">{t('admin.system.topTopic')}</th>
                </tr>
              </thead>
              <tbody>
                {data.kafka.groups.map((g) => (
                  <tr key={g.groupId} className="border-t border-border/60">
                    <td className="py-1.5 pr-4 font-mono text-[12px]">{g.groupId}</td>
                    <td className="py-1.5 pr-4 text-right tabular-nums">{g.totalLag}</td>
                    <td className="py-1.5 font-mono text-[12px] text-muted">{g.topics[0]?.topic ?? '-'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Card>
      )}
    </div>
  );
}
