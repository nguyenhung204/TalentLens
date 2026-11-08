'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import { useI18n } from '@/lib/i18n';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Skeleton } from '@/components/ui/skeleton';
import { EmptyState } from '@/components/ui/empty-state';
import { SettingsDiffDialog } from '@/components/admin/settings-diff-dialog';
import {
  ErrorBanner,
  PageHeader,
  useUnsavedChangesGuard,
} from '@/components/admin/admin-ui';
import {
  listPlatformSettings,
  updatePlatformSettings,
} from '@/features/settings/api';
import {
  PLATFORM_SETTING_GROUP_ORDER,
  type PlatformSetting,
} from '@/features/settings/types';
import {
  settingDescription,
  settingLabel,
  settingOptionLabel,
} from '@/features/settings/localize';
import {
  validateSettingValue,
  type SettingValidationError,
} from '@/features/settings/validation';

function SettingControl({
  setting,
  draft,
  invalid,
  errorId,
  onChange,
}: {
  setting: PlatformSetting;
  draft: string;
  invalid: boolean;
  errorId: string;
  onChange: (key: string, value: string) => void;
}) {
  const { t } = useI18n();
  const label = settingLabel(t, setting);
  const isDirty = draft !== setting.value;
  const ring = invalid ? 'ring-1 ring-destructive' : isDirty ? 'ring-1 ring-primary' : '';

  if (setting.type === 'boolean') {
    return (
      <label className="flex cursor-pointer items-center gap-3">
        <div className="relative">
          <input
            type="checkbox"
            className="sr-only"
            checked={draft === 'true'}
            aria-label={label}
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
        aria-label={label}
        onChange={(e) => onChange(setting.key, e.target.value)}
        className={`field-control w-full sm:max-w-xs ${ring}`}
      >
        {setting.options.map((o) => (
          <option key={o.value} value={o.value}>
            {settingOptionLabel(t, setting.key, o)}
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
      <div className="flex w-full flex-wrap items-center gap-x-3 gap-y-2 sm:w-auto sm:flex-nowrap">
        <input
          type="range"
          min={min}
          max={max}
          step={step}
          value={Number.isFinite(numDraft) ? numDraft : (min ?? 0)}
          aria-label={label}
          onChange={(e) => onChange(setting.key, e.target.value)}
          className="h-1.5 min-w-0 flex-1 cursor-pointer accent-primary sm:w-48 sm:flex-none"
        />
        <input
          type="number"
          inputMode="decimal"
          min={min}
          max={max}
          step={step}
          value={draft}
          aria-label={label}
          aria-invalid={invalid || undefined}
          aria-describedby={invalid ? errorId : undefined}
          onChange={(e) => onChange(setting.key, e.target.value)}
          className={`field-control w-24 text-right ${ring}`}
        />
        {min !== undefined && max !== undefined && (
          <span className="text-[11px] tabular-nums text-muted">
            {min} – {max}
          </span>
        )}
      </div>
    );
  }

  return (
    <input
      type="text"
      value={draft}
      aria-label={label}
      onChange={(e) => onChange(setting.key, e.target.value)}
      className={`field-control w-full sm:max-w-xs ${ring}`}
    />
  );
}

function SettingRow({
  setting,
  draft,
  validation,
  onChange,
}: {
  setting: PlatformSetting;
  draft: string;
  validation: SettingValidationError | null;
  onChange: (key: string, value: string) => void;
}) {
  const { t, locale } = useI18n();
  const isDirty = draft !== setting.value;
  const errorId = `setting-error-${setting.key}`;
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
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <p className="text-sm font-medium text-foreground">{settingLabel(t, setting)}</p>
            {isDirty && (
              <span className="rounded bg-primary/10 px-1.5 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-primary">
                {t('admin.settings.changed')}
              </span>
            )}
          </div>
          <p className="mt-0.5 text-[12px] leading-relaxed text-muted">
            {settingDescription(t, setting)}
          </p>
          <p className="mt-1 break-all text-[11px] text-muted/60">
            <code className="font-mono">{setting.key}</code>
            {' · '}
            {t('adminSettings.updatedAt', { date: dateStr })}
          </p>
        </div>
        <div className="w-full pt-0.5 sm:w-auto sm:shrink-0">
          <SettingControl
            setting={setting}
            draft={draft}
            invalid={validation !== null}
            errorId={errorId}
            onChange={onChange}
          />
          {validation && (
            <p id={errorId} role="alert" className="mt-1 text-[12px] text-destructive sm:text-right">
              {t(validation.key, validation.params)}
            </p>
          )}
        </div>
      </div>
    </div>
  );
}

function GroupCard({
  groupKey,
  settings,
  drafts,
  validations,
  onChange,
}: {
  groupKey: string;
  settings: PlatformSetting[];
  drafts: Record<string, string>;
  validations: Record<string, SettingValidationError>;
  onChange: (key: string, value: string) => void;
}) {
  const { t } = useI18n();
  const labelKey = `adminSettings.group.${groupKey}`;
  const translated = t(labelKey);
  const label = translated === labelKey ? groupKey : translated;

  return (
    <Card>
      <div className="mb-0 border-b border-border/60 pb-3">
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
            validation={validations[s.key] ?? null}
            onChange={onChange}
          />
        ))}
      </div>
    </Card>
  );
}

/** Access is enforced by the admin layout (AdminGuard). */
export default function AdminSettingsPage() {
  const { t } = useI18n();

  const [settings, setSettings] = useState<PlatformSetting[]>([]);
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const [isLoading, setIsLoading] = useState(true);
  const [isSaving, setIsSaving] = useState(false);
  const [savedAt, setSavedAt] = useState<Date | null>(null);
  const [loadFailed, setLoadFailed] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [search, setSearch] = useState('');
  const [reviewOpen, setReviewOpen] = useState(false);

  // State is written only in promise callbacks, never synchronously in the
  // mount effect; `retry` flips the loading flag itself.
  const load = useCallback(
    () =>
      listPlatformSettings()
        .then(
          (data) => {
            setSettings(data);
            setDrafts(Object.fromEntries(data.map((s) => [s.key, s.value])));
            setLoadFailed(false);
          },
          () => setLoadFailed(true),
        )
        .finally(() => setIsLoading(false)),
    [],
  );

  useEffect(() => {
    void load();
  }, [load]);

  const retry = () => {
    setIsLoading(true);
    setLoadFailed(false);
    void load();
  };

  const handleChange = useCallback((key: string, value: string) => {
    setDrafts((prev) => ({ ...prev, [key]: value }));
  }, []);

  const dirtyEntries = settings
    .filter((s) => drafts[s.key] !== undefined && drafts[s.key] !== s.value)
    .map((s) => ({ key: s.key, value: drafts[s.key] }));
  const isDirty = dirtyEntries.length > 0;

  const validations = useMemo(() => {
    const result: Record<string, SettingValidationError> = {};
    for (const s of settings) {
      const draft = drafts[s.key] ?? s.value;
      if (draft === s.value) continue;
      const error = validateSettingValue(s, draft);
      if (error) result[s.key] = error;
    }
    return result;
  }, [settings, drafts]);
  const invalidCount = Object.keys(validations).length;

  useUnsavedChangesGuard(isDirty && !isSaving, t('adminSettings.leaveConfirm'));

  const handleSave = async () => {
    if (!isDirty || invalidCount > 0) return;
    setIsSaving(true);
    setSaveError(null);
    try {
      await updatePlatformSettings(dirtyEntries);
      const fresh = await listPlatformSettings();
      setSettings(fresh);
      setDrafts(Object.fromEntries(fresh.map((s) => [s.key, s.value])));
      setSavedAt(new Date());
      setReviewOpen(false);
    } catch (err: unknown) {
      const detail = err instanceof Error ? err.message : '';
      setSaveError(detail ? `${t('adminSettings.saveError')}: ${detail}` : t('adminSettings.saveError'));
      setReviewOpen(false);
    } finally {
      setIsSaving(false);
    }
  };

  const discard = () => {
    setDrafts(Object.fromEntries(settings.map((s) => [s.key, s.value])));
    setSaveError(null);
  };

  const needle = search.trim().toLowerCase();
  const visible = useMemo(
    () =>
      needle
        ? settings.filter((s) =>
            [s.key, settingLabel(t, s), settingDescription(t, s), s.label, s.description].some((v) => (v ?? '').toLowerCase().includes(needle)),
          )
        : settings,
    [settings, needle, t],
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

  const unsavedLabel = t(
    dirtyEntries.length === 1 ? 'adminSettings.unsavedCount.one' : 'adminSettings.unsavedCount.other',
    { count: dirtyEntries.length },
  );

  return (
    <div className="space-y-5">
      <PageHeader
        title={t('adminSettings.title')}
        subtitle={t('adminSettings.subtitle')}
        actions={
          <>
            {isDirty && !isSaving && (
              <span className="text-[12px] font-medium text-amber-600" aria-live="polite">
                {unsavedLabel}
              </span>
            )}
            {savedAt && !isDirty && (
              <span className="text-[12px] text-green-600" aria-live="polite">
                {t('adminSettings.saved')}
              </span>
            )}
            {isDirty && (
              <Button size="sm" variant="ghost" disabled={isSaving} onClick={discard}>
                {t('adminSettings.discard')}
              </Button>
            )}
            <Button
              size="sm"
              onClick={() => setReviewOpen(true)}
              disabled={!isDirty || isSaving || invalidCount > 0}
              loading={isSaving}
            >
              {isSaving ? t('adminSettings.saving') : t('adminSettings.saveAll')}
            </Button>
          </>
        }
      />

      <div className="rounded-lg border border-amber-200 bg-amber-50 px-4 py-2.5 text-[12px] text-amber-800 dark:border-amber-800/40 dark:bg-amber-900/20 dark:text-amber-300">
        {t('adminSettings.restartNote')}
      </div>

      {invalidCount > 0 && (
        <p role="status" className="text-[12px] font-medium text-destructive">
          {t('adminSettings.invalidCount', { count: invalidCount })}
        </p>
      )}

      {loadFailed && <ErrorBanner message={t('adminSettings.loadError')} onRetry={retry} />}
      {saveError && <ErrorBanner message={saveError} />}

      {isLoading && (
        <div className="space-y-4">
          {[1, 2, 3].map((i) => (
            <Card key={i}>
              <Skeleton className="mb-3 h-4 w-32" />
              <div className="space-y-6">
                {[1, 2, 3].map((j) => (
                  <div key={j} className="flex justify-between gap-8">
                    <div className="flex-1 space-y-2">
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

      {!isLoading && !loadFailed && settings.length === 0 && (
        <EmptyState title={t('adminSettings.empty')} description={t('adminSettings.emptyHint')} />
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
            label: original ? settingLabel(t, original) : entry.key,
            before: original?.value ?? '',
            after: entry.value,
          };
        })}
        saving={isSaving}
        onConfirm={() => void handleSave()}
      />

      {!isLoading && (
        <div className="space-y-5">
          {orderedGroups.map((groupKey) => (
            <GroupCard
              key={groupKey}
              groupKey={groupKey}
              settings={byGroup[groupKey]}
              drafts={drafts}
              validations={validations}
              onChange={handleChange}
            />
          ))}
        </div>
      )}
    </div>
  );
}
