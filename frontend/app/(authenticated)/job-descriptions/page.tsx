'use client';

import { useEffect } from 'react';
import { useRouter } from 'next/navigation';
import { useJdStore } from '@/stores/jd-store';
import { useI18n } from '@/lib/i18n';
import { CircleNotch, Plus, CheckCircle, XCircle, Clock } from '@phosphor-icons/react';

function formatDate(dateStr: string): string {
  const date = new Date(dateStr);
  return date.toLocaleDateString(undefined, {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
  });
}

function StatusBadge({ status }: { status: string }) {
  const { t } = useI18n();

  const config: Record<string, { style: string; icon: React.ReactNode; label: string }> = {
    analyzing: {
      style: 'bg-blue-50 text-blue-700 dark:bg-blue-500/10 dark:text-blue-400',
      icon: <CircleNotch size={12} className="animate-spin" aria-hidden="true" />,
      label: t('jd.analyzing'),
    },
    completed: {
      style: 'bg-green-50 text-green-700 dark:bg-green-500/10 dark:text-green-400',
      icon: <CheckCircle size={12} aria-hidden="true" />,
      label: t('jd.completed'),
    },
    failed: {
      style: 'bg-red-50 text-red-700 dark:bg-red-500/10 dark:text-red-400',
      icon: <XCircle size={12} aria-hidden="true" />,
      label: 'Failed',
    },
  };

  const { style, icon, label } = config[status] ?? {
    style: 'bg-neutral-100 text-neutral-600 dark:bg-neutral-500/10 dark:text-neutral-400',
    icon: <Clock size={12} aria-hidden="true" />,
    label: 'Pending',
  };

  return (
    <span className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-xs font-medium ${style}`}>
      {icon}
      {label}
    </span>
  );
}

export default function JobDescriptionsPage() {
  const { t } = useI18n();
  const router = useRouter();
  const { descriptions, isLoading, error, fetchDescriptions } = useJdStore();

  useEffect(() => {
    fetchDescriptions();
  }, [fetchDescriptions]);

  return (
    <div className="mx-auto max-w-4xl space-y-6">
      <div className="flex items-center justify-between">
        <h1 className="text-lg font-semibold text-foreground">
          {t('jd.title')}
        </h1>
        <button
          onClick={() => router.push('/job-descriptions/new')}
          className="inline-flex items-center gap-1.5 rounded-md bg-accent px-3 py-2 text-[13px] font-medium text-white transition-colors hover:bg-accent-hover"
        >
          <Plus size={16} aria-hidden="true" />
          {t('jd.create')}
        </button>
      </div>

      {error && (
        <div
          role="alert"
          className="rounded-md border border-red-200 bg-red-50 p-3 text-sm text-red-700 dark:border-red-500/30 dark:bg-red-500/10 dark:text-red-400"
        >
          {error}
        </div>
      )}

      {isLoading && (
        <div className="flex items-center justify-center py-12">
          <CircleNotch
            size={28}
            className="animate-spin text-accent"
            aria-label={t('common.loading')}
          />
        </div>
      )}

      {!isLoading && !error && descriptions.length === 0 && (
        <div className="rounded-lg border border-border bg-surface p-10 text-center">
          <p className="text-sm text-muted">
            No job descriptions yet. Create one to get started.
          </p>
        </div>
      )}

      {!isLoading && descriptions.length > 0 && (
        <div className="overflow-hidden rounded-lg border border-border bg-surface">
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b border-border bg-foreground/[0.02]">
                <th className="px-4 py-3 text-left text-xs font-medium uppercase tracking-wide text-muted">
                  Title
                </th>
                <th className="px-4 py-3 text-left text-xs font-medium uppercase tracking-wide text-muted">
                  Created
                </th>
                <th className="px-4 py-3 text-right text-xs font-medium uppercase tracking-wide text-muted">
                  Status
                </th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border">
              {descriptions.map((jd) => (
                <tr
                  key={jd.id}
                  onClick={() => router.push(`/job-descriptions/${jd.id}`)}
                  className="cursor-pointer transition-colors hover:bg-foreground/[0.02]"
                  role="button"
                  tabIndex={0}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' || e.key === ' ') router.push(`/job-descriptions/${jd.id}`);
                  }}
                >
                  <td className="px-4 py-3">
                    <span className="font-medium text-foreground">{jd.title}</span>
                  </td>
                  <td className="px-4 py-3 text-muted">
                    {formatDate(jd.created_at)}
                  </td>
                  <td className="px-4 py-3 text-right">
                    <StatusBadge status={jd.analysis_status} />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
