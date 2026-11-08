'use client';

import { PageHeader } from '@/components/admin/admin-ui';
import { OutboxTableSection } from '@/components/admin/incidents/outbox-table-section';
import { useI18n } from '@/lib/i18n';

/** Incidents → Outbox: pending / failed events with retry. */
export default function AdminOutboxPage() {
  const { t } = useI18n();
  return (
    <div className="space-y-5">
      <PageHeader title={t('adminConsole.outbox.title')} subtitle={t('adminConsole.outbox.subtitle')} />
      <OutboxTableSection />
    </div>
  );
}
