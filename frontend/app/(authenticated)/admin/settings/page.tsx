'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import { useI18n } from '@/lib/i18n';
import { Card } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Skeleton } from '@/components/ui/skeleton';
import { EmptyState } from '@/components/ui/empty-state';
import { SettingsDiffDialog } from '@/components/admin/settings-diff-dialog';
import {
  listPlatformSettings,
  updatePlatformSettings,
} from '@/features/settings/api';
import {
  PLATFORM_SETTING_GROUP_ORDER,
  type PlatformSetting,
} from '@/features/settings/types';

// ── Types ─────────────────────────────────────────────────────────────────────


// ── API helpers ───────────────────────────────────────────────────────────────

// ── Individual setting control ────────────────────────────────────────────────

function SettingControl({
  setting,
  draft,
  onChange,
}: {
  setting: PlatformSetting;
  draft: string;
  onChange: (key: string, value: string) => void;
}) {
  const { t } = useI18n();
  const isDirty = draft !== setting.value;

  if (setting.type === 'boolean') {
    return (
      <label className="flex cursor-pointer items-center gap-3">
        <div className="relative">
          <input
            type="checkbox"
            className="sr-only"
            checked={draft === 'true'}
            onChange={(e) => onChange(setting.key, e.target.checked ? 'true' : 'false')}
          />
          <div
            className={`h-5 w-9 rounded-full transition-colors ${
              draft === 'true' ? 'bg-primary' : 'bg-border'
            }`}
          />
          <div
            className={`absolute top-0.5 h-4 w-4 rounded-full bg-white shadow transition-transform ${
              draft === 'true' ? 'translate-x-4' : 'translate-x-0.5'
            }`}
          />
        </div>
        <span className={`text-sm ${isDirty ? 'font-medium text-primary' : 'text-muted'}`}>
          {draft === 'true' ? t('admin.settings.on') : t('admin.settings.off')}
        </span>
      </label>
    );
  }

  if (setting.type === 'select' && Array.isArray(setting.options)) {
    return (
      <select
        value={draft}
        onChange={(e) => onChange(setting.key, e.target.value)}
        className={`field-control max-w-xs ${isDirty ? 'ring-1 ring-primary' : ''}`}
      >
        {setting.options.map((o) => (
          <option key={o.value} value={o.value}>
            {o.label}
          </option>
        ))}
      </select>
    );
  }

  if (setting.type === 'number') {
    const min = setting.min_value ?? undefined;
    const max = setting.max_value ?? undefined;
    const step = setting.step ?? 1;
    const numDraft = Number(draft);

    return (
      <div className="flex items-center gap-3">
        <input
          type="range"
          min={min}
          max={max}
          step={step}
          value={numDraft}
          onChange={(e) => onChange(setting.key, e.target.value)}
          className="h-1.5 w-48 cursor-pointer accent-primary"
        />
        <input
          type="number"
          min={min}
          max={max}
          step={step}
          value={draft}
          onChange={(e) => onChange(setting.key, e.target.value)}
          className={`field-control w-24 text-right ${isDirty ? 'ring-1 ring-primary' : ''}`}
        />
        {min !== undefined && max !== undefined && (
          <span className="text-[11px] text-muted">
            {min} – {max}
          </span>
        )}
      </div>
    );
  }

  // fallback: text input
  return (
    <input
      type="text"
      value={draft}
      onChange={(e) => onChange(setting.key, e.target.value)}
      className={`field-control max-w-xs ${isDirty ? 'ring-1 ring-primary' : ''}`}
    />
  );
}

// ── Group card ────────────────────────────────────────────────────────────────

function SettingRow({
  setting,
  draft,
  onChange,
}: {
  setting: PlatformSetting;
  draft: string;
  onChange: (key: string, value: string) => void;
}) {
  const { t, locale } = useI18n();
  const isDirty = draft !== setting.value;
  const updated = new Date(setting.updated_at);
  const dateStr = updated.toLocaleString(locale === 'vi' ? 'vi-VN' : 'en-GB', {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });

  return (
    <div
      className={`border-b border-border/60 py-4 last:border-b-0 ${
        isDirty ? 'bg-primary/5' : ''
      }`}
    >
      <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
        <div className="flex-1 min-w-0">
          <div className="flex items-center gap-2">
            <p className="text-sm font-medium text-foreground">{setting.label}</p>
            {isDirty && (
              <span className="rounded bg-primary/10 px-1.5 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-primary">
                {t('admin.settings.changed')}
              </span>
            )}
          </div>
          <p className="mt-0.5 text-[12px] leading-relaxed text-muted">
            {setting.description}
          </p>
          <p className="mt-1 text-[11px] text-muted/60">
            <code className="font-mono">{setting.key}</code>
            {' · '}
            {t('adminSettings.updatedAt', { date: dateStr })}
          </p>
        </div>
        <div className="shrink-0 pt-0.5">
          <SettingControl setting={setting} draft={draft} onChange={onChange} />
        </div>
      </div>
    </div>
  );
}

function GroupCard({
  groupKey,
  settings,
  drafts,
  onChange,
}: {
  groupKey: string;
  settings: PlatformSetting[];
  drafts: Record<string, string>;
  onChange: (key: string, value: string) => void;
}) {
  const { t } = useI18n();
  const labelKey = `adminSettings.group.${groupKey}` as Parameters<typeof t>[0];
  const label = t(labelKey);

  return (
    <Card>
      <div className="border-b border-border/60 pb-3 mb-0">
        <h2 className="text-[13px] font-semibold uppercase tracking-wide text-muted">
          {label}
        </h2>
      </div>
      <div className="divide-y divide-border/40">
        {settings.map((s) => (
          <SettingRow
            key={s.key}
            setting={s}
            draft={drafts[s.key] ?? s.value}
            onChange={onChange}
          />
        ))}
      </div>
    </Card>
  );
}

// ── Page ──────────────────────────────────────────────────────────────────────

/** Access is enforced by the admin layout (AdminGuard). */
export default function AdminSettingsPage() {
  const { t } = useI18n();

  const [settings, setSettings] = useState<PlatformSetting[]>([]);
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const [isLoading, setIsLoading] = useState(true);
  const [isSaving, setIsSaving] = useState(false);
  const [savedAt, setSavedAt] = useState<Date | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [search, setSearch] = useState('');
  const [reviewOpen, setReviewOpen] = useState(false);

  // ── Load settings ───────────────────────────────────────────────────────
  const load = useCallback(async () => {
    setIsLoading(true);
    setError(null);
    try {
      const data = await listPlatformSettings();
      setSettings(data);
      setDrafts(Object.fromEntries(data.map((s) => [s.key, s.value])));
    } catch {
      setError(t('adminSettings.loadError'));
    } finally {
      setIsLoading(false);
    }
  }, [t]);

  useEffect(() => {
    void load();
  }, [load]);

  // ── Draft management ────────────────────────────────────────────────────
  const handleChange = useCallback((key: string, value: string) => {
    setDrafts((prev) => ({ ...prev, [key]: value }));
  }, []);

  const dirtyEntries = settings
    .filter((s) => drafts[s.key] !== s.value)
    .map((s) => ({ key: s.key, value: drafts[s.key] ?? s.value }));

  const isDirty = dirtyEntries.length > 0;

  // ── Save (after the operator reviewed the diff) ─────────────────────────
  const handleSave = async () => {
    if (!isDirty) return;
    setIsSaving(true);
    setError(null);
    try {
      await updatePlatformSettings(dirtyEntries);
      // Refresh to get server-side updated_at timestamps.
      const fresh = await listPlatformSettings();
      setSettings(fresh);
      setDrafts(Object.fromEntries(fresh.map((s) => [s.key, s.value])));
      setSavedAt(new Date());
      setReviewOpen(false);
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : t('adminSettings.saveError');
      setError(msg);
    } finally {
      setIsSaving(false);
    }
  };

  // ── Grouped settings ────────────────────────────────────────────────────
  const needle = search.trim().toLowerCase();
  const visible = useMemo(
    () =>
      needle
        ? settings.filter((s) =>
            [s.key, s.label, s.description].some((v) => (v ?? '').toLowerCase().includes(needle)),
          )
        : settings,
    [settings, needle],
  );
  const byGroup: Record<string, PlatformSetting[]> = {};
  for (const s of visible) {
    (byGroup[s.group_name] ??= []).push(s);
  }
  const orderedGroups = [
    ...PLATFORM_SETTING_GROUP_ORDER.filter((g) => byGroup[g]),
    ...Object.keys(byGroup).filter(
      (g) => !PLATFORM_SETTING_GROUP_ORDER.includes(
        g as (typeof PLATFORM_SETTING_GROUP_ORDER)[number],
      ),
    ),
  ];

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
        <div>
          <h1 className="text-[20px] font-semibold tracking-tight text-foreground">
            {t('adminSettings.title')}
          </h1>
          <p className="mt-1 text-[13px] text-muted max-w-2xl">
            {t('adminSettings.subtitle')}
          </p>
        </div>
        <div className="flex items-center gap-3 shrink-0">
          {isDirty && !isSaving && (
            <span className="text-[12px] text-amber-600 font-medium">
              {dirtyEntries.length} {t('adminSettings.unsaved')}
            </span>
          )}
          {savedAt && !isDirty && (
            <span className="text-[12px] text-green-600">
              {t('adminSettings.saved')}
            </span>
          )}
          <button
            onClick={() => setReviewOpen(true)}
            disabled={!isDirty || isSaving}
            className="btn-primary px-4 py-2 text-sm disabled:opacity-50 disabled:cursor-not-allowed"
          >
            {isSaving ? t('adminSettings.saving') : t('adminSettings.saveAll')}
          </button>
        </div>
      </div>

      {/* Restart note */}
      <div className="rounded-lg border border-amber-200 bg-amber-50 px-4 py-2.5 text-[12px] text-amber-800 dark:border-amber-800/40 dark:bg-amber-900/20 dark:text-amber-300">
        {t('adminSettings.restartNote')}
      </div>

      {/* Error state */}
      {error && (
        <div
          role="alert"
          aria-live="assertive"
          className="rounded-lg border border-destructive/30 bg-destructive-subtle px-4 py-3 text-sm text-destructive"
        >
          {error}
        </div>
      )}

      {/* Loading skeleton */}
      {isLoading && (
        <div className="space-y-4">
          {[1, 2, 3].map((i) => (
            <Card key={i}>
              <Skeleton className="mb-3 h-4 w-32" />
              <div className="space-y-6">
                {[1, 2, 3].map((j) => (
                  <div key={j} className="flex justify-between gap-8">
                    <div className="space-y-2 flex-1">
                      <Skeleton className="h-3.5 w-40" />
                      <Skeleton className="h-3 w-full" />
                    </div>
                    <Skeleton className="h-8 w-48 shrink-0" />
                  </div>
                ))}
              </div>
            </Card>
          ))}
        </div>
      )}

      {!isLoading && settings.length > 0 && (
        <div>
          <label htmlFor="settings-search" className="sr-only">
            {t('admin.settings.search')}
          </label>
          <Input
            id="settings-search"
            type="search"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder={t('admin.settings.searchPlaceholder')}
            className="max-w-md"
          />
        </div>
      )}

      {!isLoading && needle && orderedGroups.length === 0 && (
        <EmptyState title={t('admin.settings.noMatch')} />
      )}

      <SettingsDiffDialog
        open={reviewOpen}
        onOpenChange={setReviewOpen}
        changes={dirtyEntries.map((entry) => {
          const original = settings.find((s) => s.key === entry.key);
          return {
            key: entry.key,
            label: original?.label ?? entry.key,
            before: original?.value ?? '',
            after: entry.value,
          };
        })}
        saving={isSaving}
        onConfirm={() => void handleSave()}
      />

      {/* Settings groups */}
      {!isLoading && (
        <div className="space-y-5">
          {orderedGroups.map((groupKey) => (
            <GroupCard
              key={groupKey}
              groupKey={groupKey}
              settings={byGroup[groupKey]}
              drafts={drafts}
              onChange={handleChange}
            />
          ))}
        </div>
      )}
    </div>
  );
}
