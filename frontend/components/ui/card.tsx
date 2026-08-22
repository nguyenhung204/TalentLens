import { cn } from '@/lib/cn';

/**
 * Base surface primitive. Cards are used only where elevation communicates
 * real hierarchy (Section 4.4) — plain sections with `border-t`/`divide-y`
 * are still preferred for simple grouping.
 */
export function Card({
  className,
  padding = true,
  ...props
}: React.HTMLAttributes<HTMLDivElement> & { padding?: boolean }) {
  return (
    <div
      className={cn(
        'rounded-lg border border-border bg-surface',
        padding && 'p-5',
        className,
      )}
      {...props}
    />
  );
}

export function CardHeader({ className, ...props }: React.HTMLAttributes<HTMLDivElement>) {
  return <div className={cn('mb-4 space-y-1', className)} {...props} />;
}

export function CardTitle({ className, ...props }: React.HTMLAttributes<HTMLHeadingElement>) {
  return <h2 className={cn('text-[15px] font-semibold text-foreground', className)} {...props} />;
}

export function CardDescription({ className, ...props }: React.HTMLAttributes<HTMLParagraphElement>) {
  return <p className={cn('text-[13px] text-muted', className)} {...props} />;
}

export function CardFooter({ className, ...props }: React.HTMLAttributes<HTMLDivElement>) {
  return (
    <div
      className={cn('mt-4 flex flex-wrap items-center gap-2 border-t border-border-subtle pt-4', className)}
      {...props}
    />
  );
}
