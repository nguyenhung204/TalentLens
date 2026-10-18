'use client';

import { useEffect } from 'react';
import { Badge, type BadgeVariant } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { useI18n, type TFunction } from '@/lib/i18n';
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

/**
 * Translate a backend enum (status, audit action, design style...) and fall
 * back to the raw value when the dictionary has no entry, so a new enum value
 * still renders something meaningful instead of an i18n key.
 */
export function enumLabel(t: TFunction, prefix: string, value: string | null | undefined): string {
  if (!value) return '-';
  const key = `${prefix}.${value}`;
  const label = t(key);
  return label === key ? value : label;
}

/** Today in the viewer's local time zone as yyyy-mm-dd (for <input type="date">). */
export function localDay(date = new Date()): string {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

/**
 * Warn before discarding unsaved edits: browser reload/close (beforeunload)
 * and in-app link navigation (capture-phase click on internal anchors, since
 * the App Router exposes no route-change event to cancel).
 */
export function useUnsavedChangesGuard(dirty: boolean, message: string) {
  useEffect(() => {
    if (!dirty) return;
    const onBeforeUnload = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = message;
      return message;
    };
    const onClick = (event: MouseEvent) => {
      if (event.defaultPrevented || event.button !== 0) return;
      if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
      const anchor = (event.target as Element | null)?.closest?.('a[href]');
      if (!(anchor instanceof HTMLAnchorElement) || anchor.target === '_blank') return;
      const url = new URL(anchor.href, window.location.href);
      if (url.origin !== window.location.origin) return;
      if (url.pathname === window.location.pathname && url.search === window.location.search) return;
      if (!window.confirm(message)) {
        event.preventDefault();
        event.stopPropagation();
      }
    };
    window.addEventListener('beforeunload', onBeforeUnload);
    document.addEventListener('click', onClick, true);
    return () => {
      window.removeEventListener('beforeunload', onBeforeUnload);
      document.removeEventListener('click', onClick, true);
    };
  }, [dirty, message]);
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
