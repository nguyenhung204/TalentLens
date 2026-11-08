'use client';

import Link from 'next/link';
import { useParams } from 'next/navigation';
import { OrgMembersSection, OrgSummarySection } from '@/components/admin/people/org-members-section';
import { useI18n } from '@/lib/i18n';

/** People → Organization detail: counts + paged members (read-only). */
export default function AdminPeopleOrganizationDetailPage() {
  const { t } = useI18n();
  const params = useParams<{ id: string }>();
  const id = typeof params?.id === 'string' ? params.id : '';
  return (
    <div className="space-y-5">
      <Link href="/admin/people/organizations" className="text-[12px] font-medium text-accent hover:underline">
        {t('adminConsole.orgs.back')}
      </Link>
      <OrgSummarySection id={id} />
      <OrgMembersSection id={id} />
    </div>
  );
}
