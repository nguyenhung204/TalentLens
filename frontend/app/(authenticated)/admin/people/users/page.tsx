'use client';

import { Suspense, useState } from 'react';
import { Skeleton } from '@/components/ui/skeleton';
import { PageHeader } from '@/components/admin/admin-ui';
import { UserDetailDrawer } from '@/components/admin/people/user-detail-drawer';
import { UsersTableSection } from '@/components/admin/people/users-table-section';
import { useI18n } from '@/lib/i18n';

/** People → Users: search, roles, account lock. */
export default function AdminPeopleUsersPage() {
  return (
    <Suspense fallback={<Skeleton className="h-64 w-full" />}>
      <Users />
    </Suspense>
  );
}

function Users() {
  const { t } = useI18n();
  const [selected, setSelected] = useState<string | null>(null);
  return (
    <div className="space-y-5">
      <PageHeader title={t('adminConsole.users.title')} subtitle={t('adminConsole.users.subtitle')} />
      <UsersTableSection onOpen={setSelected} />
      <UserDetailDrawer id={selected} onClose={() => setSelected(null)} />
    </div>
  );
}
