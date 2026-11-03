'use client';

import { useI18n } from '@/lib/i18n';
import { MicWaveform, type DeviceStatus } from '@/components/device-check';

/** Panel 3: mic / camera / screen checks; Next unlocks when all are ok. */
export function InviteDevicePanel({
  micStatus,
  camStatus,
  screenStatus,
  screenRequired,
  screenUnsupported,
  deviceReady,
  onMicResult,
  onOpenCamera,
  onTestScreen,
  onNext,
}: {
  micStatus: DeviceStatus;
  camStatus: DeviceStatus;
  screenStatus: DeviceStatus;
  screenRequired: boolean;
  screenUnsupported: boolean;
  deviceReady: boolean;
  onMicResult: (status: DeviceStatus) => void;
  onOpenCamera: () => void;
  onTestScreen: () => void;
  onNext: () => void;
}) {
  const { t } = useI18n();
  return (
    <section className="w-full shrink-0 space-y-4 p-8">
      <div>
        <h2 className="text-sm font-medium text-foreground">
          {t('invite.deviceCheck')}
        </h2>
        <p className="mt-1 text-xs text-muted">{t('invite.deviceIntro')}</p>
      </div>

      <div className="space-y-2.5">
        <div className="rounded-lg border border-border p-4">
          <div className="flex items-center justify-between gap-3">
            <span className="text-sm text-foreground">
              {t('invite.deviceMic')}{' '}
              <span className="text-xs text-muted">
                ({t('invite.required').toLowerCase()})
              </span>
            </span>
            {micStatus === 'ok' && (
              <span className="text-xs font-medium text-success">
                ✓ {t('invite.deviceWorking')}
              </span>
            )}
            {micStatus === 'denied' && (
              <span className="text-xs font-medium text-destructive">
                {t('invite.deviceBlocked')}
              </span>
            )}
          </div>
          <div className="mt-3">
            <MicWaveform onResult={onMicResult} />
          </div>
          <p className="mt-2 text-xs text-muted">{t('invite.deviceMicHint')}</p>
        </div>

        <div className="rounded-lg border border-border p-4">
          <div className="flex items-center justify-between gap-3">
            <span className="text-sm text-foreground">
              {t('invite.deviceCamera')}{' '}
              <span className="text-xs text-muted">
                ({t('invite.required').toLowerCase()})
              </span>
            </span>
            <div className="flex items-center gap-2">
              {camStatus === 'ok' && (
                <span className="text-xs font-medium text-success">
                  ✓ {t('invite.deviceWorking')}
                </span>
              )}
              {camStatus === 'denied' && (
                <span className="text-xs font-medium text-destructive">
                  {t('invite.deviceBlocked')}
                </span>
              )}
              <button
                type="button"
                onClick={onOpenCamera}
                className="rounded-md border border-border px-2.5 py-1.5 text-xs font-medium hover:bg-surface-raised transition-colors"
              >
                {camStatus === 'ok'
                  ? t('invite.deviceRetest')
                  : t('device.test')}
              </button>
            </div>
          </div>
          <p className="mt-2 text-xs text-muted">
            {t('invite.deviceCameraHint')}
          </p>
        </div>

        <div className="rounded-lg border border-border p-4">
          <div className="flex items-center justify-between gap-3">
            <span className="text-sm text-foreground">
              {t('invite.deviceScreen')}{' '}
              <span className="text-xs text-muted">
                ({t('invite.required').toLowerCase()})
              </span>
            </span>
            <div className="flex items-center gap-2">
              {screenStatus === 'ok' && (
                <span className="text-xs font-medium text-success">
                  ✓ {t('invite.deviceWorking')}
                </span>
              )}
              {screenStatus === 'denied' && (
                <span className="text-xs font-medium text-destructive">
                  {t('invite.deviceBlocked')}
                </span>
              )}
              <button
                type="button"
                onClick={onTestScreen}
                disabled={screenStatus === 'testing'}
                className="rounded-md border border-border px-2.5 py-1.5 text-xs font-medium hover:bg-surface-raised transition-colors disabled:opacity-50"
              >
                {screenStatus === 'testing'
                  ? t('common.loading')
                  : screenStatus === 'ok'
                    ? t('invite.deviceRetest')
                    : t('invite.testScreenShare')}
              </button>
            </div>
          </div>
          <p className="mt-2 text-xs text-muted">
            {t('invite.deviceScreenHint')}
          </p>
          {screenUnsupported && (
            <p
              role={screenRequired ? 'alert' : 'status'}
              className={`mt-2 rounded-md border px-3 py-2 text-xs ${
                screenRequired
                  ? 'border-destructive/30 bg-destructive/10 text-destructive'
                  : 'border-warning/30 bg-warning/10 text-foreground'
              }`}
            >
              {screenRequired
                ? t('room.compat.screenRequiredDesktop')
                : t('room.compat.screenOptionalUnavailable')}
            </p>
          )}
        </div>
      </div>

      <button
        type="button"
        onClick={onNext}
        disabled={!deviceReady}
        className="w-full rounded-md bg-accent px-3.5 py-2 text-sm font-medium text-white hover:bg-accent-hover disabled:opacity-50 transition-colors"
      >
        {t('common.next')}
      </button>
    </section>
  );
}
