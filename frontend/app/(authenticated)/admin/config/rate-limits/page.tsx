'use client';

import { PageHeader } from '@/components/admin/admin-ui';
import { RateLimitsSection } from '@/components/admin/config/rate-limits-section';
import { useI18n } from '@/lib/i18n';

/** Config → Rate limits: view and edit limits (patterns are fixed). */
export default function AdminRateLimitsPage() {
  const { t } = useI18n();
  return (
    <div className="space-y-5">
      <PageHeader title={t('adminConsole.rateLimits.title')} subtitle={t('adminConsole.rateLimits.subtitle')} />
      <RateLimitsSection />
    </div>
  );
}
