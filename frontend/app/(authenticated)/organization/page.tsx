'use client';

import { useEffect, useState } from 'react';
import { useI18n } from '@/lib/i18n';
import { useOrgStore } from '@/stores/org-store';
import { apiFetch } from '@/lib/api-client';

interface OrgDetail {
  id: string;
  name: string;
  slug: string;
  role: string;
  created_at: string;
}

export default function OrganizationPage() {
  const { t } = useI18n();
  const { orgs, currentOrgId, fetchOrgs, setCurrentOrgId } = useOrgStore();

  const [detail, setDetail] = useState<OrgDetail | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [memberEmail, setMemberEmail] = useState('');
  const [inviting, setInviting] = useState(false);
  const [inviteResult, setInviteResult] = useState<string | null>(null);

  useEffect(() => {
    void fetchOrgs();
  }, [fetchOrgs]);

  useEffect(() => {
    if (!currentOrgId) {
      setLoading(false);
      return;
    }
    setLoading(true);
    apiFetch(`/organizations/${currentOrgId}`)
      .then(async (res) => {
        if (!res.ok) throw new Error('Failed to load organization');
        setDetail(await res.json());
        setError(null);
      })
      .catch((e) => setError(e.message))
      .finally(() => setLoading(false));
  }, [currentOrgId]);

  async function handleInvite(e: React.FormEvent) {
    e.preventDefault();
    if (!currentOrgId) return;
    setInviting(true);
    setError(null);
    setInviteResult(null);
    try {
      const res = await apiFetch(`/organizations/${currentOrgId}/members`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: memberEmail }),
      });
      if (!res.ok) {
        const body = await res.json().catch(() => ({}));
        throw new Error(body.message || 'Failed to invite member');
      }
      setInviteResult(`${memberEmail} added as HR member.`);
      setMemberEmail('');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to invite member');
    } finally {
      setInviting(false);
    }
  }

  return (
    <div className="mx-auto max-w-3xl space-y-6">
      <div className="flex items-center justify-between gap-4">
        <div>
          <h1 className="text-lg font-semibold text-foreground">
            {t('organization.title')}
          </h1>
          <p className="mt-1 text-sm text-muted">
            Workspace details and HR team members.
          </p>
        </div>
        {orgs.length > 1 && (
          <select
            value={currentOrgId ?? ''}
            onChange={(e) => setCurrentOrgId(e.target.value)}
            aria-label="Switch organization"
            className="field-control w-auto min-w-[12rem]"
          >
            {orgs.map((o) => (
              <option key={o.id} value={o.id}>
                {o.name}
              </option>
            ))}
          </select>
        )}
      </div>

      {error && (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      )}

      {loading ? (
        <div className="h-32 animate-pulse rounded-lg bg-foreground/5" />
      ) : !currentOrgId ? (
        <p className="rounded-lg border border-border bg-surface p-5 text-sm text-muted">
          No organization yet. Create a workspace from the Campaigns page.
        </p>
      ) : detail ? (
        <>
          <div className="rounded-lg border border-border bg-surface p-5">
            <h2 className="text-sm font-medium uppercase tracking-wide text-muted">
              Workspace
            </h2>
            <dl className="mt-3 grid grid-cols-1 gap-3 text-sm sm:grid-cols-3">
              <div>
                <dt className="text-xs text-muted">Name</dt>
                <dd className="mt-0.5 font-medium text-foreground">
                  {detail.name}
                </dd>
              </div>
              <div>
                <dt className="text-xs text-muted">Slug</dt>
                <dd className="mt-0.5 font-mono text-foreground">
                  {detail.slug}
                </dd>
              </div>
              <div>
                <dt className="text-xs text-muted">Your role</dt>
                <dd className="mt-0.5 capitalize text-foreground">
                  {detail.role}
                </dd>
              </div>
            </dl>
          </div>

          <form
            onSubmit={handleInvite}
            className="rounded-lg border border-border bg-surface p-5"
          >
            <h2 className="text-sm font-medium uppercase tracking-wide text-muted">
              {t('organization.inviteMember')}
            </h2>
            <p className="mt-1 text-xs text-muted">
              The user must already have an account. They will be added with
              the HR role.
            </p>
            <div className="mt-3 flex gap-2">
              <input
                type="email"
                value={memberEmail}
                onChange={(e) => setMemberEmail(e.target.value)}
                required
                placeholder="colleague@company.com"
                aria-label="Member email"
                className="flex-1 rounded-md border border-border bg-surface px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-accent/30 focus:border-accent"
              />
              <button
                type="submit"
                disabled={inviting || !memberEmail.trim()}
                className="rounded-md bg-accent px-3.5 py-2 text-sm font-medium text-white hover:bg-accent-hover disabled:opacity-50 transition-colors"
              >
                {inviting ? t('common.loading') : t('organization.inviteMember')}
              </button>
            </div>
            {inviteResult && (
              <p className="mt-2 text-sm text-success">{inviteResult}</p>
            )}
          </form>
        </>
      ) : null}
    </div>
  );
}
