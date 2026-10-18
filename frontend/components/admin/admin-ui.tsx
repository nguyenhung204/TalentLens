'use client';

import { Badge, type BadgeVariant } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { useI18n } from '@/lib/i18n';
import type { CardLevel } from '@/features/admin/status-cards';

export const LEVEL_VARIANT: Record<CardLevel, BadgeVariant> = {
  ok: 'success',
  warn: 'warning',
  error: 'destructive',
  unknown: 'neutral',
};

export function LevelBadge({ level }: { level: CardLevel }) {
  const { t } = useI18n();
  return <Badge variant={LEVEL_VARIANT[level]}>{t(`admin.level.${level}`)}</Badge>;
}

/** Locale-aware date-time, '-' for empty. */
export function formatDateTime(value: string | null | undefined, locale: string): string {
  if (!value) return '-';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '-';
  return date.toLocaleString(locale === 'vi' ? 'vi-VN' : 'en-GB', {
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

export function PageHeader({
  title,
  subtitle,
  actions,
}: {
  title: string;
  subtitle?: string;
  actions?: React.ReactNode;
}) {
  return (
    <header className="mb-5 flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
      <div>
        <h1 className="text-[20px] font-semibold tracking-tight text-foreground">{title}</h1>
        {subtitle && <p className="mt-1 max-w-2xl text-[13px] text-muted">{subtitle}</p>}
      </div>
      {actions && <div className="flex shrink-0 flex-wrap items-center gap-2">{actions}</div>}
    </header>
  );
}

export function ErrorBanner({ message, onRetry }: { message: string; onRetry?: () => void }) {
  const { t } = useI18n();
  return (
    <div
      role="alert"
      className="mb-4 flex flex-wrap items-center justify-between gap-3 rounded-lg border border-destructive/30 bg-destructive-subtle px-4 py-3 text-sm text-destructive"
    >
      <span>{message}</span>
      {onRetry && (
        <Button size="xs" variant="secondary" onClick={onRetry}>
          {t('admin.common.retry')}
        </Button>
      )}
    </div>
  );
}

/** Pretty JSON block for redacted payloads / headers. */
export function JsonBlock({ value }: { value: unknown }) {
  return (
    <pre className="max-h-80 overflow-auto rounded-md border border-border bg-surface-raised p-3 font-mono text-[11px] leading-relaxed text-foreground">
      {typeof value === 'string' ? value : JSON.stringify(value, null, 2)}
    </pre>
  );
}
