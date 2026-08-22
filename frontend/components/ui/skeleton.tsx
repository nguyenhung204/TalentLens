import { cn } from '@/lib/cn';

/**
 * Shape-matched loading placeholder. Prefer this over a generic spinner
 * when the final layout shape is known (Section 4.5).
 */
export function Skeleton({ className, ...props }: React.HTMLAttributes<HTMLDivElement>) {
  return (
    <div
      className={cn('animate-pulse rounded-md bg-foreground/8 motion-reduce:animate-none', className)}
      aria-hidden="true"
      {...props}
    />
  );
}

/** Skeleton rows shaped like a data-table body, for table loading states. */
export function SkeletonTableRows({ rows = 5, columns = 4 }: { rows?: number; columns?: number }) {
  return (
    <div className="divide-y divide-border-subtle" aria-hidden="true">
      {Array.from({ length: rows }).map((_, r) => (
        <div key={r} className="flex items-center gap-4 px-4 py-3">
          {Array.from({ length: columns }).map((_, c) => (
            <Skeleton key={c} className={cn('h-3.5', c === 0 ? 'w-1/4' : 'flex-1')} />
          ))}
        </div>
      ))}
    </div>
  );
}
