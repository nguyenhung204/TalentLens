'use client';

import * as RadixDialog from '@radix-ui/react-dialog';
import { X } from '@phosphor-icons/react';
import { cn } from '@/lib/cn';

export const Dialog = RadixDialog.Root;
export const DialogTrigger = RadixDialog.Trigger;
export const DialogClose = RadixDialog.Close;

/**
 * Modal dialog built on Radix's unstyled primitive (focus trap, ESC to
 * close, scroll lock, and ARIA wiring come from Radix; all visuals are
 * TalentLens tokens). Panel radius uses --radius-lg per the Shape
 * Consistency Lock (dialogs are the "lg" tier).
 */
export function DialogContent({
  className,
  children,
  title,
  description,
  showClose = true,
}: {
  className?: string;
  children: React.ReactNode;
  title: React.ReactNode;
  description?: React.ReactNode;
  showClose?: boolean;
}) {
  return (
    <RadixDialog.Portal>
      <RadixDialog.Overlay className="fixed inset-0 z-50 bg-black/40 transition-opacity duration-[var(--duration-base)]" />
      <RadixDialog.Content
        className={cn(
          'fixed left-1/2 top-1/2 z-50 w-full max-w-md -translate-x-1/2 -translate-y-1/2',
          'rounded-lg border border-border bg-surface p-6 shadow-lg',
          'focus:outline-none',
          className,
        )}
      >
        <div className="mb-4 space-y-1">
          <RadixDialog.Title className="text-[15px] font-semibold text-foreground">
            {title}
          </RadixDialog.Title>
          {description && (
            <RadixDialog.Description className="text-[13px] text-muted">
              {description}
            </RadixDialog.Description>
          )}
        </div>
        {children}
        {showClose && (
          <RadixDialog.Close
            aria-label="Close"
            className="absolute right-4 top-4 rounded-md p-1 text-muted transition-colors hover:bg-surface-raised hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/40"
          >
            <X size={16} weight="bold" aria-hidden="true" />
          </RadixDialog.Close>
        )}
      </RadixDialog.Content>
    </RadixDialog.Portal>
  );
}
