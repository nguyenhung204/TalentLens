'use client';

import { Briefcase, Info, User } from '@phosphor-icons/react';
import { useI18n } from '@/lib/i18n';
import { useAuthStore } from '@/stores/auth-store';
import {
  useCandidateHome,
  type CandidateTab,
} from '@/features/candidates/use-candidate-home';
import { CandidateHistorySection } from '@/features/candidates/candidate-history-section';
import {
  CandidateGuideSection,
  CandidateProfileSection,
} from '@/features/candidates/candidate-profile-section';

const tabClass = (active: boolean) =>
  `flex items-center gap-2 border-b-2 px-3.5 py-2.5 text-sm font-medium transition-colors ${
    active
      ? 'border-accent text-foreground'
      : 'border-transparent text-muted hover:text-foreground'
  }`;

export default function CandidateHomePage() {
  const { t } = useI18n();
  const user = useAuthStore((s) => s.user);
  const home = useCandidateHome();
  const { activeTab, setActiveTab, history, profile } = home;

  const displayName = profile?.full_name?.trim() || user?.email?.split('@')[0] || '';
  const selectTab = (tab: CandidateTab) => () => setActiveTab(tab);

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
          onClick={selectTab('interviews')}
          className={tabClass(activeTab === 'interviews')}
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
          onClick={selectTab('profile')}
          className={tabClass(activeTab === 'profile')}
        >
          <User size={16} aria-hidden="true" />
          <span>{t('candidateHome.tabProfile')}</span>
        </button>

        <button
          type="button"
          onClick={selectTab('guide')}
          className={tabClass(activeTab === 'guide')}
        >
          <Info size={16} aria-hidden="true" />
          <span>{t('candidateHome.tabGuide')}</span>
        </button>
      </div>

      {activeTab === 'interviews' && (
        <CandidateHistorySection
          history={history}
          loading={home.loadingHistory}
          error={home.historyError}
        />
      )}
      {activeTab === 'profile' && (
        <CandidateProfileSection home={home} email={user?.email} />
      )}
      {activeTab === 'guide' && <CandidateGuideSection />}

    </div>
  );
}
