import { cn } from '@/lib/cn';

/**
 * Container — Swiss-grid max-width wrapper.
 * Max-w-7xl (1280px) for marketing pages, consistent 6/8 horizontal padding.
 */
export function Container({ className, ...props }: React.HTMLAttributes<HTMLDivElement>) {
  return (
    <div
      className={cn('mx-auto w-full max-w-7xl px-6 lg:px-10', className)}
      {...props}
    />
  );
}

/**
 * Section — vertical rhythm unit for all marketing sections.
 *
 * Generous vertical breathing room follows the editorial principle that
 * negative space is not wasted space — it is the visual pause between
 * movements in a composition. Each section gets identical top/bottom
 * padding so the rhythm is mechanical and trustworthy, not arbitrary.
 */
export function Section({
  className,
  ...props
}: React.HTMLAttributes<HTMLElement>) {
  return (
    <section
      className={cn('py-20 sm:py-24 lg:py-28', className)}
      {...props}
    />
  );
}

/**
 * SectionLabel — the editorial eyebrow/overline component.
 * Used as the opening label of every section: caps, tracked, muted.
 * Mirrors the `.text-eyebrow` CSS utility but as a typed React element
 * so it stays consistent without manual class re-entry.
 */
export function SectionLabel({
  className,
  children,
  ...props
}: React.HTMLAttributes<HTMLParagraphElement>) {
  return (
    <p
      className={cn(
        'text-[11px] font-medium uppercase tracking-[0.14em] text-muted',
        className,
      )}
      {...props}
    >
      {children}
    </p>
  );
}

/**
 * EditorialRule — a full-width 1 px hairline separator.
 * Used as both section dividers and decorative structural elements
 * in the Swiss/editorial tradition: structure made visible.
 */
export function EditorialRule({ className }: { className?: string }) {
  return (
    <hr
      className={cn('border-0 border-t border-border', className)}
      aria-hidden="true"
    />
  );
}
