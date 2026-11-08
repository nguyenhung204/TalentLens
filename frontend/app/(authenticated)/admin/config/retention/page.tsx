'use client';

import { PageHeader } from '@/components/admin/admin-ui';
import { RetentionSection } from '@/components/admin/config/retention-section';
import { useI18n } from '@/lib/i18n';

/** Config → Retention: policy from env and the latest purge run (read-only). */
export default function AdminRetentionPage() {
  const { t } = useI18n();
  return (
    <div className="space-y-5">
      <PageHeader title={t('adminConsole.retention.title')} subtitle={t('adminConsole.retention.subtitle')} />
      <RetentionSection />
    </div>
  );
}
