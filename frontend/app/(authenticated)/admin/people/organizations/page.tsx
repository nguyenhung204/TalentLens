'use client';

import { PageHeader } from '@/components/admin/admin-ui';
import { OrgsTableSection } from '@/components/admin/people/orgs-table-section';
import { useI18n } from '@/lib/i18n';

/** People → Organizations: read-only list with activity counts. */
export default function AdminPeopleOrganizationsPage() {
  const { t } = useI18n();
  return (
    <div className="space-y-5">
      <PageHeader title={t('adminConsole.orgs.title')} subtitle={t('adminConsole.orgs.subtitle')} />
      <OrgsTableSection />
    </div>
  );
}
