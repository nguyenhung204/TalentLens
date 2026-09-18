'use client';

'use client';

import { forwardRef } from 'react';
import { Slot } from '@radix-ui/react-slot';
import { SpinnerGap } from '@phosphor-icons/react';
import { cn } from '@/lib/cn';

export type ButtonVariant = 'primary' | 'secondary' | 'ghost' | 'destructive' | 'inverse';
export type ButtonSize    = 'xs' | 'sm' | 'md' | 'lg';

export interface ButtonProps extends React.ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: ButtonVariant;
  size?: ButtonSize;
  /** Render the child element instead of a <button> (e.g. wrapping a <Link>). */
  asChild?: boolean;
  /** Shows a spinner and disables the button while preserving layout. */
  loading?: boolean;
  leftIcon?: React.ReactNode;
  rightIcon?: React.ReactNode;
}

/**
 * Button — editorial product primitive.
 *
 * Design decisions:
 * - Radius uses --radius-md (10px): tight enough to feel precise, soft enough
 *   to avoid the "sharp corporate form" feel. Consistent with inputs.
 * - Primary: accent fill. No gradients, no glow — a flat, confident surface.
 * - Secondary: bg-surface-raised + border. Reads as inert until hovered.
 * - Ghost: transparent until hovered — for icon buttons, sidebar toggles,
 *   table row actions where visual weight must be zero at rest.
 * - Inverse: white surface + accent text — for CTAs placed on dark/accent
 *   backgrounds (CtaBand, dark hero sections).
 * - Destructive: red fill — used only for irreversible actions with a confirm.
 * - The `active:translate-y-px` tactile press effect is intentional: it gives
 *   buttons a physical "click" quality without JS or animation overhead.
 * - Sizes:
 *     xs  : table row actions, tight lists   (h-7)
 *     sm  : toolbar and header actions       (h-8)
 *     md  : default forms and dialogs        (h-9)
 *     lg  : marketing CTAs, auth forms       (h-11)
 */

const VARIANT_CLASS: Record<ButtonVariant, string> = {
  primary:
    'bg-accent text-white border border-transparent hover:bg-accent-hover',
  secondary:
    'bg-surface-raised text-foreground border border-border hover:bg-surface-overlay hover:border-border-strong',
  ghost:
    'bg-transparent text-muted border border-transparent hover:bg-surface-raised hover:text-foreground',
  destructive:
    'bg-destructive text-white border border-transparent hover:bg-destructive/90',
  inverse:
    'bg-white text-accent border border-transparent hover:bg-white/90',
};

const SIZE_CLASS: Record<ButtonSize, string> = {
  xs: 'h-7  px-2.5 text-[12px] gap-1   rounded-[var(--radius-sm)]',
  sm: 'h-8  px-3   text-[13px] gap-1.5',
  md: 'h-9  px-4   text-[14px] gap-2',
  lg: 'h-11 px-5   text-[15px] gap-2',
};

export const Button = forwardRef<HTMLButtonElement, ButtonProps>(
  (
    {
      className,
      variant = 'primary',
      size    = 'md',
      asChild = false,
      loading = false,
      disabled,
      leftIcon,
      rightIcon,
      children,
      ...props
    },
    ref,
  ) => {
    const sharedClass = cn(
      // Base shape + typography
      'inline-flex shrink-0 items-center justify-center whitespace-nowrap',
      'rounded-[var(--radius-md)] font-medium leading-none',
      // Transitions
      'transition-colors duration-[var(--duration-fast)]',
      // Tactile press
      'active:translate-y-px',
      // Disabled
      'disabled:opacity-40 disabled:cursor-not-allowed disabled:active:translate-y-0',
      // Focus ring — accent, offset for visibility
      'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/40 focus-visible:ring-offset-2 focus-visible:ring-offset-background',
      VARIANT_CLASS[variant],
      SIZE_CLASS[size],
      className,
    );

    // asChild delegates the element type to the child (e.g. Next.js <Link>).
    // Icon slots are not supported in asChild mode — the Slot component
    // requires a single child element.
    if (asChild) {
      return (
        <Slot
          ref={ref}
          className={sharedClass}
          {...(props as React.HTMLAttributes<HTMLElement>)}
        >
          {children}
        </Slot>
      );
    }

    const spinnerSize = size === 'lg' ? 17 : size === 'xs' ? 12 : 15;

    return (
      <button
        ref={ref}
        disabled={disabled || loading}
        aria-busy={loading || undefined}
        className={sharedClass}
        {...props}
      >
        {loading ? (
          <SpinnerGap
            size={spinnerSize}
            className="animate-spin motion-reduce:animate-none"
            aria-hidden="true"
          />
        ) : (
          leftIcon
        )}
        {children}
        {!loading && rightIcon}
      </button>
    );
  },
);

Button.displayName = 'Button';
