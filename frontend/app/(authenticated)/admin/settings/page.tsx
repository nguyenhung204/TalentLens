'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { useI18n } from '@/lib/i18n';
import { useAuthStore } from '@/stores/auth-store';
import { Card } from '@/components/ui/card';
import { Skeleton } from '@/components/ui/skeleton';

// ── Types ─────────────────────────────────────────────────────────────────────

interface SelectOption {
  value: string;
  label: string;
}

interface PlatformSetting {
  key: string;
  value: string;
  group_name: string;
  label: string;
  description: string;
  type: 'string' | 'number' | 'boolean' | 'select';
  options?: SelectOption[] | null;
  min_value?: number | null;
  max_value?: number | null;
  step?: number | null;
  updated_at: string;
}

const GROUP_ORDER = [
  'tts_general',
  'tts_vieneu',
  'stt_endpointing',
  'stt_sensitivity',
  'stt_quality',
];

// ── API helpers ───────────────────────────────────────────────────────────────

const API_BASE = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:3001';

async function fetchSettings(): Promise<PlatformSetting[]> {
  const res = await fetch(`${API_BASE}/settings`, { credentials: 'include' });
  if (!res.ok) throw new Error('fetch failed');
  return res.json();
}

async function bulkSave(entries: { key: string; value: string }[]): Promise<void> {
  const res = await fetch(`${API_BASE}/settings/bulk`, {
    method: 'POST',
    credentials: 'include',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ settings: entries }),
  });
  if (!res.ok) {
    const body = await res.json().catch(() => ({}));
    throw new Error((body as { message?: string }).message ?? 'save failed');
  }
}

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
          {draft === 'true' ? 'Enabled' : 'Disabled'}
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
  const isDirty = draft !== setting.value;
  const updated = new Date(setting.updated_at);
  const dateStr = updated.toLocaleString(undefined, {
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
                changed
              </span>
            )}
          </div>
          <p className="mt-0.5 text-[12px] leading-relaxed text-muted">
            {setting.description}
          </p>
          <p className="mt-1 text-[11px] text-muted/60">
            key: <code className="font-mono">{setting.key}</code>
            {' · '}updated {dateStr}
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

export default function AdminSettingsPage() {
  const router = useRouter();
  const { t } = useI18n();
  const { user } = useAuthStore();

  const [accessChecked, setAccessChecked] = useState(false);
  const [settings, setSettings] = useState<PlatformSetting[]>([]);
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const [isLoading, setIsLoading] = useState(true);
  const [isSaving, setIsSaving] = useState(false);
  const [savedAt, setSavedAt] = useState<Date | null>(null);
  const [error, setError] = useState<string | null>(null);
  const saveErrorRef = useRef<string | null>(null);

  // ── Access guard ────────────────────────────────────────────────────────
  useEffect(() => {
    if (!user || !user.roles.includes('admin')) {
      router.replace('/');
      return;
    }
    setAccessChecked(true);
  }, [user, router]);

  // ── Load settings ───────────────────────────────────────────────────────
  const load = useCallback(async () => {
    setIsLoading(true);
    setError(null);
    try {
      const data = await fetchSettings();
      setSettings(data);
      setDrafts(Object.fromEntries(data.map((s) => [s.key, s.value])));
    } catch {
      setError(t('adminSettings.loadError'));
    } finally {
      setIsLoading(false);
    }
  }, [t]);

  useEffect(() => {
    if (accessChecked) load();
  }, [accessChecked, load]);

  // ── Draft management ────────────────────────────────────────────────────
  const handleChange = useCallback((key: string, value: string) => {
    setDrafts((prev) => ({ ...prev, [key]: value }));
  }, []);

  const dirtyEntries = settings
    .filter((s) => drafts[s.key] !== s.value)
    .map((s) => ({ key: s.key, value: drafts[s.key] ?? s.value }));

  const isDirty = dirtyEntries.length > 0;

  // ── Save ────────────────────────────────────────────────────────────────
  const handleSave = async () => {
    if (!isDirty) return;
    setIsSaving(true);
    saveErrorRef.current = null;
    setError(null);
    try {
      await bulkSave(dirtyEntries);
      // Refresh to get server-side updated_at timestamps.
      const fresh = await fetchSettings();
      setSettings(fresh);
      setDrafts(Object.fromEntries(fresh.map((s) => [s.key, s.value])));
      setSavedAt(new Date());
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : t('adminSettings.saveError');
      setError(msg);
    } finally {
      setIsSaving(false);
    }
  };

  // ── Grouped settings ────────────────────────────────────────────────────
  const byGroup: Record<string, PlatformSetting[]> = {};
  for (const s of settings) {
    (byGroup[s.group_name] ??= []).push(s);
  }
  const orderedGroups = [
    ...GROUP_ORDER.filter((g) => byGroup[g]),
    ...Object.keys(byGroup).filter((g) => !GROUP_ORDER.includes(g)),
  ];

  if (!accessChecked) return null;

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
            onClick={handleSave}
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
