'use client';

import { useState } from 'react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Skeleton } from '@/components/ui/skeleton';
import { showToast } from '@/components/toast-stack';
import { ErrorBanner } from '@/components/admin/admin-ui';
import { adminErrorText } from '@/components/admin/people/admin-error-text';
import type { RateLimitItem } from '@/features/admin/config-api';
import { perMinute, validateRateLimit, type RateLimitDraft } from '@/features/admin/rate-limit-validation';
import { useRateLimits, useUpdateRateLimit } from '@/hooks/admin/use-rate-limits';
import { useI18n } from '@/lib/i18n';

/** Rate limits: inline edit of limits only (no create/delete, no pattern edit). */
export function RateLimitsSection() {
  const { t } = useI18n();
  const { data, isLoading, isError, error, refetch } = useRateLimits();

  if (isLoading) return <Skeleton className="h-64 w-full" />;
  if (isError || !data) {
    return (
      <ErrorBanner
        message={error instanceof Error ? error.message : t('adminConsole.rateLimits.loadError')}
        onRetry={() => void refetch()}
      />
    );
  }
  return (
    <div className="space-y-4">
      <p role="status" className="rounded-lg border border-border bg-surface-raised px-4 py-2.5 text-[13px] text-muted">
        {t('adminConsole.rateLimits.applyNote', { seconds: data.reloadIntervalSeconds })}
      </p>
      <Card className="overflow-x-auto p-0">
        <table className="w-full text-left text-[13px]">
          <thead className="text-[11px] uppercase text-muted">
            <tr>
              <th className="px-4 py-2">{t('adminConsole.rateLimits.col.pattern')}</th>
              <th className="px-2 py-2">{t('adminConsole.rateLimits.col.method')}</th>
              <th className="px-2 py-2">{t('adminConsole.rateLimits.col.maxRequests')}</th>
              <th className="px-2 py-2">{t('adminConsole.rateLimits.col.window')}</th>
              <th className="px-2 py-2">{t('adminConsole.rateLimits.col.rate')}</th>
              <th className="px-2 py-2">{t('adminConsole.rateLimits.col.exempt')}</th>
              <th className="px-4 py-2" />
            </tr>
          </thead>
          <tbody>
            {data.items.map((item) => (
              <RateLimitRow key={`${item.id}:${item.maxRequests}:${item.windowSeconds}:${item.exempt}`} item={item} />
            ))}
          </tbody>
        </table>
        {data.items.length === 0 && <p className="px-4 py-6 text-[13px] text-muted">{t('adminConsole.rateLimits.empty')}</p>}
      </Card>
      <Card className="space-y-2">
        <h2 className="text-[14px] font-semibold text-foreground">{t('adminConsole.rateLimits.builtIn')}</h2>
        <p className="text-[12px] text-muted">{t('adminConsole.rateLimits.builtInHint')}</p>
        <ul className="flex flex-wrap gap-1.5" aria-label={t('adminConsole.rateLimits.builtIn')}>
          {data.builtInExempt.map((pattern) => (
            <li key={pattern}>
              <Badge variant="neutral">
                <span className="font-mono">{pattern}</span>
              </Badge>
            </li>
          ))}
        </ul>
      </Card>
    </div>
  );
}

function toDraft(item: RateLimitItem): RateLimitDraft {
  return { maxRequests: item.maxRequests, windowSeconds: item.windowSeconds, exempt: item.exempt };
}

function RateLimitRow({ item }: { item: RateLimitItem }) {
  const { t } = useI18n();
  const update = useUpdateRateLimit();
  const [maxText, setMaxText] = useState(String(item.maxRequests));
  const [windowText, setWindowText] = useState(String(item.windowSeconds));
  const [exempt, setExempt] = useState(item.exempt);
  const draft: RateLimitDraft = { maxRequests: Number(maxText), windowSeconds: Number(windowText), exempt };
  const original = toDraft(item);
  const dirty =
    draft.maxRequests !== original.maxRequests ||
    draft.windowSeconds !== original.windowSeconds ||
    draft.exempt !== original.exempt;
  // Blank inputs read as 0 and fail the bounds.
  const problem = validateRateLimit(draft, item.isCatchAll);
  const rate = problem === 'maxRequests' || problem === 'windowSeconds' ? null : perMinute(draft.maxRequests, draft.windowSeconds);
  const label = `${item.httpMethod ?? '*'} ${item.endpointPattern}`;

  async function save() {
    if (problem || !dirty) return;
    try {
      await update.mutateAsync({ id: item.id, patch: draft });
      showToast(t('adminConsole.rateLimits.saved'), 'success');
    } catch (e) {
      showToast(adminErrorText(t, e, 'adminConsole.rateLimits.saveError'), 'error');
    }
  }

  return (
    <tr className="border-t border-border/60 align-top" data-testid={`rate-limit-${item.endpointPattern}`}>
      <td className="px-4 py-2">
        <span className="font-mono text-[12px] text-foreground">{item.endpointPattern}</span>
        {item.isCatchAll && <p className="text-[11px] text-muted">{t('adminConsole.rateLimits.catchAll')}</p>}
      </td>
      <td className="px-2 py-2 font-mono text-[12px] text-muted">{item.httpMethod ?? t('adminConsole.rateLimits.anyMethod')}</td>
      <td className="px-2 py-2">
        <Input
          type="number"
          inputMode="numeric"
          className="w-28"
          aria-label={`${t('adminConsole.rateLimits.col.maxRequests')} ${label}`}
          value={maxText}
          onChange={(e) => setMaxText(e.target.value)}
        />
      </td>
      <td className="px-2 py-2">
        <Input
          type="number"
          inputMode="numeric"
          className="w-24"
          aria-label={`${t('adminConsole.rateLimits.col.window')} ${label}`}
          value={windowText}
          onChange={(e) => setWindowText(e.target.value)}
        />
      </td>
      <td className="whitespace-nowrap px-2 py-2 tabular-nums text-muted">
        {rate === null ? '-' : t('adminConsole.rateLimits.perMinute', { value: rate })}
      </td>
      <td className="px-2 py-2">
        <input
          type="checkbox"
          className="mt-2 h-4 w-4 accent-[var(--color-accent)]"
          aria-label={`${t('adminConsole.rateLimits.col.exempt')} ${label}`}
          checked={exempt}
          disabled={item.isCatchAll && !exempt}
          onChange={(e) => setExempt(e.target.checked)}
        />
      </td>
      <td className="px-4 py-2 text-right">
        <Button size="xs" disabled={!dirty || problem !== null} loading={update.isPending} onClick={() => void save()}>
          {t('adminConsole.rateLimits.save')}
        </Button>
        {dirty && problem && (
          <p role="alert" className="mt-1 max-w-56 text-left text-[11px] text-destructive">
            {t(`adminConsole.rateLimits.invalid.${problem}`)}
          </p>
        )}
      </td>
    </tr>
  );
}
