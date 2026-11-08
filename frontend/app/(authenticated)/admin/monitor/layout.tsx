'use client';

import { useOpsLiveBuffer } from '@/hooks/admin/use-ops-live-buffer';

/** Every monitor page feeds the shared live buffer from the one status query. */
export default function AdminMonitorLayout({ children }: { children: React.ReactNode }) {
  useOpsLiveBuffer();
  return <>{children}</>;
}
