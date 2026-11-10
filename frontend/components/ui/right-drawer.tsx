'use client';

import * as RadixDialog from '@radix-ui/react-dialog';
import { X } from '@phosphor-icons/react';
import { cn } from '@/lib/cn';
import { useI18n } from '@/lib/i18n';

export const RightDrawer = RadixDialog.Root;
export const RightDrawerTrigger = RadixDialog.Trigger;
export const RightDrawerClose = RadixDialog.Close;

interface RightDrawerContentProps {
  title: React.ReactNode;
  description?: React.ReactNode;
  children: React.ReactNode;
  className?: string;
  /** Pinned under the scrolling body (actions that must stay in view). */
  footer?: React.ReactNode;
}

/**
 * Right-side drawer panel for quick edits and detail views.
 *
 * Design intent:
 * - Slides in from the right on all screen sizes (unlike MobileDrawer which
 *   uses bottom on small screens).
 * - Narrow enough to feel like a contextual panel, wide enough to host
 *   substantive forms or previews.
 * - Uses the same Radix Dialog primitives as the modal Dialog for consistent
 *   focus trapping, ESC handling, and ARIA behaviour.
 */
export function RightDrawerContent({
  title,
  description,
  children,
  className,
  footer,
}: RightDrawerContentProps) {
  const { t } = useI18n();
  return (
    <RadixDialog.Portal>
      <RadixDialog.Overlay className="fixed inset-0 z-50 bg-black/40 transition-opacity duration-[var(--duration-base)]" />
      <RadixDialog.Content
        className={cn(
          'fixed inset-y-0 right-0 z-50 flex w-full max-w-lg flex-col',
          'border-l border-border bg-surface shadow-xl',
          'focus:outline-none',
          className,
        )}
      >
        <div className="flex h-14 shrink-0 items-center justify-between border-b border-border px-5">
          <div className="min-w-0">
            <RadixDialog.Title className="truncate text-[15px] font-semibold text-foreground">
              {title}
            </RadixDialog.Title>
            {description && (
              <RadixDialog.Description className="truncate text-[13px] text-muted">
                {description}
              </RadixDialog.Description>
            )}
          </div>
          <RadixDialog.Close
            aria-label={t('common.close')}
            className="rounded-md p-1.5 text-muted transition-colors hover:bg-surface-raised hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/40"
          >
            <X size={18} weight="bold" aria-hidden="true" />
          </RadixDialog.Close>
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto p-5">{children}</div>
        {footer && <div className="shrink-0 border-t border-border bg-surface px-5 py-4">{footer}</div>}
      </RadixDialog.Content>
    </RadixDialog.Portal>
  );
}
