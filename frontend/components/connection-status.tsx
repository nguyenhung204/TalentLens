'use client';

interface ConnectionStatusProps {
  status: 'idle' | 'connecting' | 'connected' | 'buffering' | 'disconnected' | 'reconnecting';
}

const statusConfig: Record<
  ConnectionStatusProps['status'],
  { color: string; label: string; pulse: boolean }
> = {
  connected: { color: 'bg-success', label: 'Connected', pulse: false },
  buffering: { color: 'bg-warning', label: 'Buffering', pulse: true },
  disconnected: { color: 'bg-destructive', label: 'Disconnected', pulse: false },
  reconnecting: { color: 'bg-warning', label: 'Reconnecting...', pulse: true },
  connecting: { color: 'bg-warning', label: 'Connecting...', pulse: true },
  idle: { color: 'bg-muted/40', label: 'Idle', pulse: false },
};

export function ConnectionStatus({ status }: ConnectionStatusProps) {
  const { color, label, pulse } = statusConfig[status];

  return (
    <div
      className="flex items-center gap-1.5"
      role="status"
      aria-live="polite"
      aria-label={`Connection status: ${label}`}
    >
      <span className={`inline-block h-1.5 w-1.5 rounded-full ${color} ${pulse ? 'animate-pulse' : ''}`} />
      <span className="text-xs text-muted">{label}</span>
    </div>
  );
}
