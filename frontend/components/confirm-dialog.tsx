'use client';

import { useCallback, useEffect, useState } from 'react';
import * as RadixDialog from '@radix-ui/react-dialog';
import { WarningOctagon, Question, X } from '@phosphor-icons/react';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/cn';
import { useI18n } from '@/lib/i18n';

export interface ConfirmModalOptions {
  title: React.ReactNode;
  description?: React.ReactNode;
  confirmText?: string;
  cancelText?: string;
  variant?: 'destructive' | 'primary';
}

interface ConfirmModalEventDetail extends ConfirmModalOptions {
  resolve: (value: boolean) => void;
}

declare global {
  interface WindowEventMap {
    'interview:confirm': CustomEvent<ConfirmModalEventDetail>;
  }
}

/**
 * Imperative helper to open a confirmation modal anywhere in the app.
 * Replaces window.confirm with a beautiful, accessible modal dialog.
 *
 * Example:
 *   const ok = await confirmModal({
 *     title: 'Xóa chiến dịch tuyển dụng',
 *     description: 'Hành động này không thể hoàn tác.',
 *     confirmText: 'Xóa',
 *     cancelText: 'Hủy',
 *     variant: 'destructive',
 *   });
 *   if (!ok) return;
 */
export function confirmModal(options: ConfirmModalOptions): Promise<boolean> {
  if (typeof window === 'undefined') {
    return Promise.resolve(false);
  }
  return new Promise<boolean>((resolve) => {
    window.dispatchEvent(
      new CustomEvent<ConfirmModalEventDetail>('interview:confirm', {
        detail: {
          ...options,
          resolve,
        },
      }),
    );
  });
}

/**
 * Global ConfirmModalContainer that listens for `interview:confirm` events.
 * Mount this once in `Providers` alongside `ToastStack`.
 */
export function ConfirmModalContainer() {
  const { t } = useI18n();
  const [open, setOpen] = useState(false);
  const [current, setCurrent] = useState<ConfirmModalEventDetail | null>(null);

  const handleConfirmEvent = useCallback((event: CustomEvent<ConfirmModalEventDetail>) => {
    // If a dialog is already open, cancel the previous one
    if (current?.resolve) {
      current.resolve(false);
    }
    setCurrent(event.detail);
    setOpen(true);
  }, [current]);

  useEffect(() => {
    window.addEventListener('interview:confirm', handleConfirmEvent);
    return () => {
      window.removeEventListener('interview:confirm', handleConfirmEvent);
    };
  }, [handleConfirmEvent]);

  function handleClose(result: boolean) {
    if (current?.resolve) {
      current.resolve(result);
    }
    setOpen(false);
    setCurrent(null);
  }

  if (!current) return null;

  const isDestructive = current.variant !== 'primary';
  const confirmLabel = current.confirmText ?? (isDestructive ? t('common.confirmDeleteAction') : t('common.confirm'));
  const cancelLabel = current.cancelText ?? t('common.cancel');

  return (
    <RadixDialog.Root open={open} onOpenChange={(isOpen) => !isOpen && handleClose(false)}>
      <RadixDialog.Portal>
        <RadixDialog.Overlay className="fixed inset-0 z-50 bg-black/50 backdrop-blur-sm transition-opacity duration-[var(--duration-base)]" />
        <RadixDialog.Content
          className={cn(
            'fixed left-1/2 top-1/2 z-50 w-full max-w-md -translate-x-1/2 -translate-y-1/2',
            'rounded-xl border border-border bg-surface p-6 shadow-xl',
            'focus:outline-none animate-in fade-in zoom-in-95 duration-150',
          )}
        >
          <div className="flex items-start gap-4">
            {/* Modal Icon Badge */}
            <div
              className={cn(
                'flex h-11 w-11 shrink-0 items-center justify-center rounded-full',
                isDestructive
                  ? 'bg-destructive/15 text-destructive'
                  : 'bg-accent/15 text-accent',
              )}
            >
              {isDestructive ? (
                <WarningOctagon size={24} weight="fill" />
              ) : (
                <Question size={24} weight="fill" />
              )}
            </div>

            {/* Title & Description */}
            <div className="flex-1 space-y-1.5 pt-0.5">
              <RadixDialog.Title className="text-[16px] font-semibold text-foreground leading-snug">
                {current.title}
              </RadixDialog.Title>
              {current.description && (
                <RadixDialog.Description className="text-[13px] text-muted leading-relaxed">
                  {current.description}
                </RadixDialog.Description>
              )}
            </div>
          </div>

          {/* Action Buttons */}
          <div className="mt-6 flex items-center justify-end gap-3 pt-2">
            <Button
              type="button"
              variant="secondary"
              size="sm"
              onClick={() => handleClose(false)}
            >
              {cancelLabel}
            </Button>
            <Button
              type="button"
              variant={isDestructive ? 'destructive' : 'primary'}
              size="sm"
              onClick={() => handleClose(true)}
              autoFocus
            >
              {confirmLabel}
            </Button>
          </div>

          {/* Close X Button */}
          <RadixDialog.Close
            aria-label={t('common.close')}
            onClick={() => handleClose(false)}
            className="absolute right-4 top-4 rounded-md p-1 text-muted transition-colors hover:bg-surface-raised hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/40"
          >
            <X size={16} weight="bold" aria-hidden="true" />
          </RadixDialog.Close>
        </RadixDialog.Content>
      </RadixDialog.Portal>
    </RadixDialog.Root>
  );
}

/**
 * Declarative component variant for standard controlled usage.
 */
export function ConfirmDialog({
  open,
  onOpenChange,
  title,
  description,
  confirmText,
  cancelText,
  variant = 'destructive',
  onConfirm,
  loading = false,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: React.ReactNode;
  description?: React.ReactNode;
  confirmText?: string;
  cancelText?: string;
  variant?: 'destructive' | 'primary';
  onConfirm: () => void | Promise<void>;
  loading?: boolean;
}) {
  const { t } = useI18n();
  const isDestructive = variant === 'destructive';

  return (
    <RadixDialog.Root open={open} onOpenChange={onOpenChange}>
      <RadixDialog.Portal>
        <RadixDialog.Overlay className="fixed inset-0 z-50 bg-black/50 backdrop-blur-sm transition-opacity duration-[var(--duration-base)]" />
        <RadixDialog.Content
          className={cn(
            'fixed left-1/2 top-1/2 z-50 w-full max-w-md -translate-x-1/2 -translate-y-1/2',
            'rounded-xl border border-border bg-surface p-6 shadow-xl',
            'focus:outline-none animate-in fade-in zoom-in-95 duration-150',
          )}
        >
          <div className="flex items-start gap-4">
            <div
              className={cn(
                'flex h-11 w-11 shrink-0 items-center justify-center rounded-full',
                isDestructive
                  ? 'bg-destructive/15 text-destructive'
                  : 'bg-accent/15 text-accent',
              )}
            >
              {isDestructive ? (
                <WarningOctagon size={24} weight="fill" />
              ) : (
                <Question size={24} weight="fill" />
              )}
            </div>

            <div className="flex-1 space-y-1.5 pt-0.5">
              <RadixDialog.Title className="text-[16px] font-semibold text-foreground leading-snug">
                {title}
              </RadixDialog.Title>
              {description && (
                <RadixDialog.Description className="text-[13px] text-muted leading-relaxed">
                  {description}
                </RadixDialog.Description>
              )}
            </div>
          </div>

          <div className="mt-6 flex items-center justify-end gap-3 pt-2">
            <Button
              type="button"
              variant="secondary"
              size="sm"
              disabled={loading}
              onClick={() => onOpenChange(false)}
            >
              {cancelText ?? t('common.cancel')}
            </Button>
            <Button
              type="button"
              variant={isDestructive ? 'destructive' : 'primary'}
              size="sm"
              loading={loading}
              disabled={loading}
              onClick={async () => {
                await onConfirm();
                onOpenChange(false);
              }}
            >
              {confirmText ?? (isDestructive ? t('common.confirmDeleteAction') : t('common.confirm'))}
            </Button>
          </div>

          <RadixDialog.Close
            aria-label={t('common.close')}
            className="absolute right-4 top-4 rounded-md p-1 text-muted transition-colors hover:bg-surface-raised hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/40"
          >
            <X size={16} weight="bold" aria-hidden="true" />
          </RadixDialog.Close>
        </RadixDialog.Content>
      </RadixDialog.Portal>
    </RadixDialog.Root>
  );
}
