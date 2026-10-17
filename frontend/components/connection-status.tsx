'use client';

import { useI18n } from '@/lib/i18n';
import type { InterviewSessionStore } from '@/stores/interview-session-store';

interface ConnectionStatusProps {
  status: InterviewSessionStore['connectionStatus'];
}

const STATUS_META: Record<
  ConnectionStatusProps['status'],
  { color: string; labelKey: string; pulse: boolean }
> = {
  connected: { color: 'bg-success', labelKey: 'connection.connected', pulse: false },
  buffering: { color: 'bg-warning', labelKey: 'connection.buffering', pulse: true },
  checking_microphone: { color: 'bg-warning', labelKey: 'connection.checkingMicrophone', pulse: true },
  disconnected: { color: 'bg-destructive', labelKey: 'connection.disconnected', pulse: false },
  session_expired: { color: 'bg-destructive', labelKey: 'connection.sessionExpired', pulse: false },
  reconnecting: { color: 'bg-warning', labelKey: 'connection.reconnecting', pulse: true },
  connecting: { color: 'bg-warning', labelKey: 'connection.connecting', pulse: true },
  idle: { color: 'bg-muted/40', labelKey: 'connection.idle', pulse: false },
};

export function ConnectionStatus({ status }: ConnectionStatusProps) {
  const { t } = useI18n();
  const { color, labelKey, pulse } = STATUS_META[status];
  const label = t(labelKey);

  return (
    <div
      className="flex items-center gap-1.5"
      role="status"
      aria-live="polite"
      aria-label={label}
    >
      <span className={`inline-block h-1.5 w-1.5 rounded-full ${color} ${pulse ? 'animate-pulse' : ''}`} />
      <span className="text-xs text-muted">{label}</span>
    </div>
  );
}
