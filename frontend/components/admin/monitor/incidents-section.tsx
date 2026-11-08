'use client';

import Link from 'next/link';
import { ArrowRight, CheckCircle, WarningCircle, XCircle } from '@phosphor-icons/react';
import { Card } from '@/components/ui/card';
import { Skeleton } from '@/components/ui/skeleton';
import { buildIncidents } from '@/features/admin/incidents';
import type { OpsStatus } from '@/features/admin/types';
import { useI18n } from '@/lib/i18n';

/** "Sự cố hiện tại": what is broken right now, errors first, each with a link. */
export function IncidentsSection({
  status,
  isLoading,
}: {
  status: OpsStatus | undefined;
  isLoading: boolean;
}) {
  const { t } = useI18n();
  const incidents = status ? buildIncidents(status) : [];
  return (
    <Card className="space-y-3" data-testid="incidents-section">
      <h2 className="text-[14px] font-semibold text-foreground">
        {t('adminConsole.overview.incidents')}
      </h2>
      {isLoading ? (
        <div className="space-y-2">
          <Skeleton className="h-4 w-full" />
          <Skeleton className="h-4 w-2/3" />
        </div>
      ) : !status ? (
        <p className="text-[13px] text-muted">{t('adminConsole.overview.incidentsUnavailable')}</p>
      ) : incidents.length === 0 ? (
        <p className="flex items-center gap-2 text-[13px] text-muted">
          <CheckCircle size={16} className="text-success" aria-hidden="true" />
          {t('adminConsole.overview.noIncidents')}
        </p>
      ) : (
        <ul className="divide-y divide-border/60">
          {incidents.map((incident) => (
            <li key={incident.key} data-level={incident.level}>
              <Link
                href={incident.href}
                className="flex items-center gap-2 py-2 text-[13px] text-foreground hover:text-accent"
              >
                {incident.level === 'error' ? (
                  <XCircle size={16} className="shrink-0 text-destructive" aria-hidden="true" />
                ) : (
                  <WarningCircle size={16} className="shrink-0 text-warning" aria-hidden="true" />
                )}
                <span className="sr-only">{t(`admin.level.${incident.level}`)}: </span>
                <span className="flex-1">{t(incident.messageKey, incident.params)}</span>
                <ArrowRight size={12} aria-hidden="true" className="text-muted" />
              </Link>
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}
