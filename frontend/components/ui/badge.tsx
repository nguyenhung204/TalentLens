import { cn } from '@/lib/cn';

export type BadgeVariant = 'neutral' | 'accent' | 'success' | 'warning' | 'destructive';

const VARIANT_CLASS: Record<BadgeVariant, string> = {
  neutral: 'border-border bg-surface-raised text-muted',
  accent: 'border-accent/20 bg-accent-subtle text-accent',
  success: 'border-success/20 bg-success-subtle text-success',
  warning: 'border-warning/20 bg-warning-subtle text-warning',
  destructive: 'border-destructive/20 bg-destructive-subtle text-destructive',
};

export interface BadgeProps extends React.HTMLAttributes<HTMLSpanElement> {
  variant?: BadgeVariant;
  /** Small pulsing dot for in-progress states (e.g. "Scanning...", "Uploading"). */
  pulse?: boolean;
}

/**
 * Status/label pill. One shape system (full radius, per the Shape
 * Consistency Lock) shared by import status, question-bank tags, fit
 * scores, and campaign status everywhere in the product.
 */
export function Badge({ className, variant = 'neutral', pulse = false, children, ...props }: BadgeProps) {
  return (
    <span
      className={cn(
        'inline-flex items-center gap-1.5 rounded-full border px-2 py-0.5 text-xs font-medium',
        VARIANT_CLASS[variant],
        className,
      )}
      {...props}
    >
      {pulse && <span className="h-1.5 w-1.5 shrink-0 animate-pulse rounded-full bg-current" aria-hidden="true" />}
      {children}
    </span>
  );
}
