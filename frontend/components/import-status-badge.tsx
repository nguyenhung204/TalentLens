'use client';

const BADGE_CLASS: Record<string, string> = {
  ready: 'bg-success/10 text-success border-success/20',
  confirmed: 'bg-success/10 text-success border-success/20',
  needs_review: 'bg-warning/10 text-warning border-warning/20',
  duplicate: 'bg-destructive/10 text-destructive border-destructive/20',
  extracting: 'bg-accent/10 text-accent border-accent/20',
  pending_upload: 'bg-muted/10 text-muted border-border',
};

export function ImportStatusBadge({
  status,
  label,
}: {
  status: string;
  label: string;
}) {
  const className = BADGE_CLASS[status] ?? 'bg-muted/10 text-muted border-border';
  const pulsing = status === 'extracting' || status === 'pending_upload';
  return (
    <span
      className={`inline-flex items-center gap-1.5 rounded-full border px-2 py-0.5 text-xs font-medium ${className}`}
    >
      {pulsing && (
        <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-current" />
      )}
      {label}
    </span>
  );
}
