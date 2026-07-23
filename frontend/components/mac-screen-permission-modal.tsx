'use client';

import { useI18n } from '@/lib/i18n';

interface MacScreenPermissionModalProps {
  open: boolean;
  onClose: () => void;
  variant: 'MAC_SCREEN_PERMISSION' | 'WRONG_SURFACE' | 'NOT_ALLOWED';
}

export function MacScreenPermissionModal({
  open,
  onClose,
  variant,
}: MacScreenPermissionModalProps) {
  const { t } = useI18n();
  if (!open) return null;

  const isMac = variant === 'MAC_SCREEN_PERMISSION';
  const isWrongSurface = variant === 'WRONG_SURFACE';

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-background/80 backdrop-blur-sm">
      <div className="mx-4 max-w-lg rounded-lg border border-border bg-surface p-6 shadow-lg">
        <h2 className="text-base font-semibold text-foreground">
          {isWrongSurface
            ? t('invite.screenWrongSurfaceTitle')
            : t('invite.screenPermissionTitle')}
        </h2>
        <p className="mt-2 text-sm text-muted">
          {isWrongSurface
            ? t('invite.screenWrongSurfaceDetail')
            : isMac
              ? t('invite.screenMacPermissionDetail')
              : t('invite.screenPermissionDetail')}
        </p>
        {isMac && (
          <ol className="mt-4 list-decimal space-y-1 pl-5 text-xs text-muted">
            <li>{t('invite.screenMacStep1')}</li>
            <li>{t('invite.screenMacStep2')}</li>
            <li>{t('invite.screenMacStep3')}</li>
            <li>{t('invite.screenMacStep4')}</li>
          </ol>
        )}
        <button
          type="button"
          onClick={onClose}
          className="mt-6 w-full rounded-md bg-accent px-4 py-2 text-sm font-medium text-white hover:bg-accent-hover"
        >
          {t('common.close')}
        </button>
      </div>
    </div>
  );
}
