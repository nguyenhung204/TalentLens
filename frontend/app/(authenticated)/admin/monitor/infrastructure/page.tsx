'use client';

import { CapacitySection } from '@/components/admin/monitor/capacity-section';
import { DependenciesSection } from '@/components/admin/monitor/dependencies-section';
import { MonitorHeader } from '@/components/admin/monitor/monitor-header';
import { WorkersSection } from '@/components/admin/monitor/workers-section';
import { useOpsStatus } from '@/hooks/admin/use-ops-status';
import { useI18n } from '@/lib/i18n';

/** Infrastructure: dependencies (state + latency), workers, live capacity and live charts. */
export default function AdminMonitorInfrastructurePage() {
  const { t } = useI18n();
  const { data, isLoading } = useOpsStatus();
  return (
    <div className="space-y-5">
      <MonitorHeader title={t('adminConsole.infra.title')} subtitle={t('adminConsole.infra.subtitle')} />
      <div className="grid grid-cols-1 gap-4 xl:grid-cols-2">
        <DependenciesSection status={data} isLoading={isLoading} />
        <WorkersSection />
      </div>
      <CapacitySection status={data} isLoading={isLoading} />
    </div>
  );
}
