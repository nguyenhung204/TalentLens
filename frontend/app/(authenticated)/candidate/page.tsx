'use client';

import { useEffect, useState } from 'react';
import {
  Briefcase,
  Buildings,
  CheckCircle,
  Clock,
  EnvelopeSimple,
  Info,
  LinkSimple,
  PencilSimple,
  User,
  VideoCamera,
  X,
} from '@phosphor-icons/react';
import { useI18n } from '@/lib/i18n';
import { apiFetch, apiJson } from '@/lib/api-client';
import { formatDateTime, formatDuration } from '@/lib/report-model';
import { useAuthStore } from '@/stores/auth-store';
import { Button } from '@/components/ui/button';
import { Field } from '@/components/ui/input';

interface InterviewHistoryItem {
  id: string;
  title: string;
  company_name: string;
  status: string;
  created_at: string;
  completed_at: string | null;
  duration_seconds: number | null;
}

interface UserProfile {
  id?: string;
  user_id?: string;
  full_name?: string | null;
  phone?: string | null;
  bio?: string | null;
}

type CandidateTab = 'interviews' | 'profile' | 'guide';

function statusBadgeClass(status: string): string {
  if (status === 'completed') return 'bg-success-subtle text-success border-success/30';
  if (['created', 'starting', 'interviewing', 'paused'].includes(status)) return 'bg-accent/10 text-accent border-accent/30';
  if (['awaiting_media', 'evaluating'].includes(status)) return 'bg-warning-subtle text-warning border-warning/30';
  return 'bg-surface-raised text-muted border-border';
}

function statusLabel(status: string, t: (key: string) => string): string {
  if (status === 'completed') return t('candidateHome.statusCompleted');
  if (['created', 'starting', 'interviewing', 'paused'].includes(status)) return t('candidateHome.statusInProgress');
  if (['awaiting_media', 'evaluating'].includes(status)) return t('candidateHome.statusProcessing');
  return t('candidateHome.statusUnavailable');
}

export default function CandidateHomePage() {
  const { t, locale } = useI18n();
  const user = useAuthStore((s) => s.user);

  const [activeTab, setActiveTab] = useState<CandidateTab>('interviews');

  // History state
  const [history, setHistory] = useState<InterviewHistoryItem[]>([]);
  const [loadingHistory, setLoadingHistory] = useState(true);
  const [historyError, setHistoryError] = useState(false);

  // Profile state
  const [profile, setProfile] = useState<UserProfile | null>(null);
  const [isEditing, setIsEditing] = useState(false);
  const [fullName, setFullName] = useState('');
  const [phone, setPhone] = useState('');
  const [bio, setBio] = useState('');
  const [savingProfile, setSavingProfile] = useState(false);
  const [profileFeedback, setProfileFeedback] = useState<{ type: 'success' | 'error'; message: string } | null>(null);

  useEffect(() => {
    void apiJson<{ items: InterviewHistoryItem[] }>('/history?page=1&pageSize=50')
      .then((response) => setHistory(response.items))
      .catch(() => setHistoryError(true))
      .finally(() => setLoadingHistory(false));

    void apiJson<UserProfile>('/users/profile')
      .then((data) => {
        setProfile(data);
        setFullName(data.full_name ?? '');
        setPhone(data.phone ?? '');
        setBio(data.bio ?? '');
      })
      .catch(() => {
        // Fallback for new accounts
      });
  }, []);

  async function handleSaveProfile(e: React.FormEvent) {
    e.preventDefault();
    setSavingProfile(true);
    setProfileFeedback(null);

    try {
      const response = await apiFetch('/users/profile', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          full_name: fullName.trim(),
          phone: phone.trim() || null,
          bio: bio.trim() || null,
        }),
      });

      if (!response.ok) {
        throw new Error(t('candidateHome.profileError'));
      }

      const updated = (await response.json()) as UserProfile;
      setProfile(updated);
      setIsEditing(false);
      setProfileFeedback({ type: 'success', message: t('candidateHome.profileSaved') });
    } catch (err) {
      setProfileFeedback({
        type: 'error',
        message: err instanceof Error ? err.message : t('candidateHome.profileError'),
      });
    } finally {
      setSavingProfile(false);
    }
  }

  const displayName = profile?.full_name?.trim() || user?.email?.split('@')[0] || '';

  return (
    <div className="space-y-6">

      {/* ── Page Header ─────────────────────────────────────────────── */}
      <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-foreground">
            {displayName
              ? t('candidateHome.greeting', { name: displayName })
              : t('candidateHome.title')}
          </h1>
          <p className="mt-0.5 text-sm text-muted">{user?.email}</p>
        </div>
        <span className="inline-flex w-fit items-center gap-1.5 rounded-full border border-border bg-surface px-3 py-1 text-xs font-medium text-foreground shadow-2xs">
          <User size={14} className="text-accent" aria-hidden="true" />
          {t('candidateHome.roleCandidate')}
        </span>
      </div>

      {/* ── Clean Horizontal Tabs ───────────────────────────────────── */}
      <div className="flex items-center gap-2 border-b border-border">
        <button
          type="button"
          onClick={() => setActiveTab('interviews')}
          className={`flex items-center gap-2 border-b-2 px-3.5 py-2.5 text-sm font-medium transition-colors ${
            activeTab === 'interviews'
              ? 'border-accent text-foreground'
              : 'border-transparent text-muted hover:text-foreground'
          }`}
        >
          <Briefcase size={16} aria-hidden="true" />
          <span>{t('candidateHome.tabInterviews')}</span>
          {history.length > 0 && (
            <span className="ml-1 rounded-full bg-surface-raised px-2 py-0.5 text-[11px] font-semibold text-muted">
              {history.length}
            </span>
          )}
        </button>

        <button
          type="button"
          onClick={() => setActiveTab('profile')}
          className={`flex items-center gap-2 border-b-2 px-3.5 py-2.5 text-sm font-medium transition-colors ${
            activeTab === 'profile'
              ? 'border-accent text-foreground'
              : 'border-transparent text-muted hover:text-foreground'
          }`}
        >
          <User size={16} aria-hidden="true" />
          <span>{t('candidateHome.tabProfile')}</span>
        </button>

        <button
          type="button"
          onClick={() => setActiveTab('guide')}
          className={`flex items-center gap-2 border-b-2 px-3.5 py-2.5 text-sm font-medium transition-colors ${
            activeTab === 'guide'
              ? 'border-accent text-foreground'
              : 'border-transparent text-muted hover:text-foreground'
          }`}
        >
          <Info size={16} aria-hidden="true" />
          <span>{t('candidateHome.tabGuide')}</span>
        </button>
      </div>

      {/* ── TAB 1: Interviews ─────────────────────────────────────────── */}
      {activeTab === 'interviews' && (
        <section className="rounded-lg border border-border bg-surface shadow-xs">
          <div className="border-b border-border px-6 py-4">
            <h2 className="text-sm font-semibold text-foreground">
              {t('candidateHome.historyTitle')}
            </h2>
            <p className="mt-0.5 text-xs text-muted">
              {t('candidateHome.historyDescription')}
            </p>
          </div>

          {loadingHistory ? (
            <p className="px-6 py-12 text-center text-sm text-muted">
              {t('candidateHome.historyLoading')}
            </p>
          ) : historyError ? (
            <p className="px-6 py-12 text-center text-sm text-destructive">
              {t('candidateHome.historyError')}
            </p>
          ) : history.length === 0 ? (
            <div className="flex flex-col items-center justify-center px-6 py-14 text-center">
              <div className="mb-3 flex h-12 w-12 items-center justify-center rounded-full bg-surface-raised text-muted">
                <VideoCamera size={24} aria-hidden="true" />
              </div>
              <p className="text-sm font-medium text-foreground">
                {t('candidateHome.historyEmpty')}
              </p>
              <p className="mt-1 max-w-sm text-xs text-muted">
                {t('candidateHome.intro')}
              </p>
            </div>
          ) : (
            <ul className="divide-y divide-border">
              {history.map((session) => (
                <li
                  key={session.id}
                  className="flex flex-col gap-3 px-6 py-4.5 sm:flex-row sm:items-center sm:justify-between hover:bg-surface-raised/40 transition-colors"
                >
                  <div className="min-w-0 space-y-1">
                    <p className="truncate text-sm font-semibold text-foreground">
                      {session.title}
                    </p>
                    <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted">
                      <span className="inline-flex items-center gap-1.5 text-foreground/80 font-medium">
                        <Buildings size={14} className="text-accent shrink-0" aria-hidden="true" />
                        {session.company_name || 'TalentLens'}
                      </span>
                      <span>·</span>
                      <span>
                        {formatDateTime(session.completed_at ?? session.created_at, locale)}
                      </span>
                      {session.duration_seconds != null && session.duration_seconds > 0 && (
                        <>
                          <span>·</span>
                          <span>
                            {t('candidateHome.duration', {
                              duration: formatDuration(session.duration_seconds),
                            })}
                          </span>
                        </>
                      )}
                    </div>
                  </div>

                  <div className="flex shrink-0 items-center">
                    <span
                      className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs font-medium ${statusBadgeClass(
                        session.status,
                      )}`}
                    >
                      <Clock size={13} aria-hidden="true" />
                      {statusLabel(session.status, t)}
                    </span>
                  </div>
                </li>
              ))}
            </ul>
          )}
        </section>
      )}

      {/* ── TAB 2: Personal Profile ──────────────────────────────────── */}
      {activeTab === 'profile' && (
        <section className="rounded-lg border border-border bg-surface shadow-xs">
          <div className="flex items-center justify-between border-b border-border px-6 py-4">
            <div>
              <h2 className="text-sm font-semibold text-foreground">
                {t('candidateHome.profileTitle')}
              </h2>
              <p className="mt-0.5 text-xs text-muted">
                {t('candidateHome.profileDescription')}
              </p>
            </div>
            {!isEditing && (
              <Button
                type="button"
                variant="secondary"
                size="sm"
                onClick={() => {
                  setFullName(profile?.full_name ?? '');
                  setPhone(profile?.phone ?? '');
                  setBio(profile?.bio ?? '');
                  setProfileFeedback(null);
                  setIsEditing(true);
                }}
                leftIcon={<PencilSimple size={14} />}
              >
                {t('candidateHome.editProfile')}
              </Button>
            )}
          </div>

          {profileFeedback && (
            <div
              className={`mx-6 mt-4 flex items-center gap-2 rounded-md border px-4 py-2.5 text-xs ${
                profileFeedback.type === 'success'
                  ? 'border-success/30 bg-success-subtle text-success'
                  : 'border-destructive/30 bg-destructive-subtle text-destructive'
              }`}
            >
              {profileFeedback.type === 'success' && (
                <CheckCircle size={16} className="shrink-0" />
              )}
              {profileFeedback.message}
            </div>
          )}

          {isEditing ? (
            <form onSubmit={handleSaveProfile} className="space-y-4.5 p-6">
              <Field label={t('candidateHome.fullName')} htmlFor="profile-fullname">
                <input
                  id="profile-fullname"
                  type="text"
                  value={fullName}
                  onChange={(e) => setFullName(e.target.value)}
                  disabled={savingProfile}
                  className="field-control"
                  placeholder={t('candidateHome.fullName')}
                  required
                />
              </Field>

              <Field label={t('candidateHome.phone')} htmlFor="profile-phone">
                <input
                  id="profile-phone"
                  type="tel"
                  value={phone}
                  onChange={(e) => setPhone(e.target.value)}
                  disabled={savingProfile}
                  className="field-control"
                  placeholder="0912345678"
                />
              </Field>

              <Field label={t('candidateHome.bio')} htmlFor="profile-bio">
                <textarea
                  id="profile-bio"
                  rows={3}
                  value={bio}
                  onChange={(e) => setBio(e.target.value)}
                  disabled={savingProfile}
                  className="field-control resize-none"
                  placeholder={t('candidateHome.bio')}
                />
              </Field>

              <div className="flex items-center justify-end gap-2 pt-2">
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  onClick={() => {
                    setIsEditing(false);
                    setProfileFeedback(null);
                  }}
                  disabled={savingProfile}
                  leftIcon={<X size={14} />}
                >
                  {t('candidateHome.cancelEdit')}
                </Button>
                <Button
                  type="submit"
                  size="sm"
                  loading={savingProfile}
                  disabled={savingProfile}
                >
                  {savingProfile
                    ? t('candidateHome.savingProfile')
                    : t('candidateHome.saveProfile')}
                </Button>
              </div>
            </form>
          ) : (
            <div className="grid grid-cols-1 gap-6 p-6 sm:grid-cols-2 lg:grid-cols-3">
              <div>
                <p className="text-xs font-medium text-muted">{t('candidateHome.fullName')}</p>
                <p className="mt-1 text-sm font-semibold text-foreground">
                  {profile?.full_name || t('candidateHome.notSet')}
                </p>
              </div>
              <div>
                <p className="text-xs font-medium text-muted">{t('candidateHome.email')}</p>
                <p className="mt-1 text-sm font-semibold text-foreground">{user?.email || '-'}</p>
              </div>
              <div>
                <p className="text-xs font-medium text-muted">{t('candidateHome.phone')}</p>
                <p className="mt-1 text-sm font-semibold text-foreground">
                  {profile?.phone || t('candidateHome.notSet')}
                </p>
              </div>
              {profile?.bio && (
                <div className="sm:col-span-2 lg:col-span-3">
                  <p className="text-xs font-medium text-muted">{t('candidateHome.bio')}</p>
                  <p className="mt-1 text-sm leading-relaxed text-foreground">{profile.bio}</p>
                </div>
              )}
            </div>
          )}
        </section>
      )}

      {/* ── TAB 3: Guide / How it works ─────────────────────────────── */}
      {activeTab === 'guide' && (
        <div className="space-y-4">
          <div className="rounded-lg border border-border bg-surface p-6 shadow-xs">
            <h2 className="text-base font-semibold text-foreground">
              {t('candidateHome.tabGuide')}
            </h2>
            <p className="mt-1 text-xs text-muted">
              {t('candidateHome.intro')}
            </p>

            <ol className="mt-6 space-y-4">
              <li className="flex items-start gap-3.5 text-sm text-foreground">
                <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-accent/10 text-accent font-semibold text-xs">
                  1
                </span>
                <div className="pt-0.5">
                  <p className="font-medium text-foreground">{t('candidateHome.step1')}</p>
                </div>
              </li>
              <li className="flex items-start gap-3.5 text-sm text-foreground">
                <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-accent/10 text-accent font-semibold text-xs">
                  2
                </span>
                <div className="pt-0.5">
                  <p className="font-medium text-foreground">{t('candidateHome.step2')}</p>
                </div>
              </li>
              <li className="flex items-start gap-3.5 text-sm text-foreground">
                <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-accent/10 text-accent font-semibold text-xs">
                  3
                </span>
                <div className="pt-0.5">
                  <p className="font-medium text-foreground">{t('candidateHome.step3')}</p>
                </div>
              </li>
            </ol>
          </div>

          <p className="text-xs text-muted px-1">{t('candidateHome.note')}</p>
        </div>
      )}

    </div>
  );
}
