'use client';

import { useEffect, useState } from 'react';
import { useI18n } from '@/lib/i18n';
import { useOrgStore } from '@/stores/org-store';
import { Button } from '@/components/ui/button';
import { Card, CardHeader, CardTitle, CardDescription } from '@/components/ui/card';
import { Skeleton } from '@/components/ui/skeleton';
import {
  getOrganization,
  inviteOrganizationMember,
} from '@/features/organizations/api';
import type { OrganizationDetail } from '@/features/organizations/types';

export default function OrganizationPage() {
  const { t } = useI18n();
  const { orgs, currentOrgId, fetchOrgs, setCurrentOrgId } = useOrgStore();

  const [detail, setDetail] = useState<OrganizationDetail | null>(null);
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
      setDetail(null);
      setError(null);
      setLoading(false);
      return;
    }
    let active = true;
    setLoading(true);
    void getOrganization(currentOrgId)
      .then((organization) => {
        if (!active) return;
        setDetail(organization);
        setError(null);
      })
      .catch((reason: unknown) => {
        if (!active) return;
        setError(
          reason instanceof Error ? reason.message : 'Failed to load organization',
        );
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [currentOrgId]);

  async function handleInvite(e: React.FormEvent) {
    e.preventDefault();
    if (!currentOrgId) return;
    setInviting(true);
    setError(null);
    setInviteResult(null);
    try {
      await inviteOrganizationMember(currentOrgId, { email: memberEmail });
      setInviteResult(`${memberEmail} added as HR member.`);
      setMemberEmail('');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to invite member');
    } finally {
      setInviting(false);
    }
  }

  return (
    <div className="space-y-6">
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
        <Skeleton className="h-32 w-full" />
      ) : !currentOrgId ? (
        <p className="rounded-lg border border-border bg-surface p-5 text-sm text-muted">
          No organization yet. Create a workspace from the Campaigns page.
        </p>
      ) : detail ? (
        <>
          <Card>
            <CardHeader>
              <CardTitle className="text-sm font-medium uppercase tracking-wide text-muted">
                Workspace
              </CardTitle>
            </CardHeader>
            <dl className="grid grid-cols-1 gap-3 text-sm sm:grid-cols-3">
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
          </Card>

          <Card>
            <form onSubmit={handleInvite}>
              <CardHeader>
                <CardTitle className="text-sm font-medium uppercase tracking-wide text-muted">
                  {t('organization.inviteMember')}
                </CardTitle>
                <CardDescription>
                  The user must already have an account. They will be added with
                  the HR role.
                </CardDescription>
              </CardHeader>
              <div className="flex gap-2">
                <input
                  type="email"
                  value={memberEmail}
                  onChange={(e) => setMemberEmail(e.target.value)}
                  required
                  placeholder="colleague@company.com"
                  aria-label="Member email"
                  className="field-control flex-1"
                />
                <Button
                  type="submit"
                  disabled={inviting || !memberEmail.trim()}
                  loading={inviting}
                >
                  {t('organization.inviteMember')}
                </Button>
              </div>
              {inviteResult && (
                <p className="mt-2 text-sm text-success">{inviteResult}</p>
              )}
            </form>
          </Card>
        </>
      ) : null}
    </div>
  );
}
