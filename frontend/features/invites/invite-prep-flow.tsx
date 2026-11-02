'use client';

import type { Locale } from '@/types/i18n';
import { CameraTestModal } from '@/components/device-check';
import { MacScreenPermissionModal } from '@/components/mac-screen-permission-modal';
import { INVITE_FLOW_STEPS, type InviteInfo, type InviteStep } from './types';
import { useInviteFlow } from './use-invite-flow';
import { InviteHeader, InviteStepRail } from './invite-header';
import {
  InviteErrorPanel,
  InviteLoginPanel,
  InviteVerifyingPanel,
} from './invite-status-panels';
import { InviteClaimPanel, InviteReadyPanel } from './invite-claim-panel';
import { InviteConsentPanel } from './invite-consent-panel';
import { InviteDevicePanel } from './invite-device-panel';

/** Candidate prep flow once the invite is verified: claim -> consent -> devices -> start. */
export function InvitePrepFlow(props: {
  token: string;
  interviewLocale: Locale;
  initialInvite: InviteInfo;
  initialStep: InviteStep;
  initialError: string | null;
}) {
  const flow = useInviteFlow(props);
  const { step, error, invite } = flow;
  const activeIndex = INVITE_FLOW_STEPS.indexOf(step);

  return (
    <div className="flex min-h-screen items-center justify-center bg-background px-4 py-8">
      <div className="w-full max-w-2xl space-y-6">
        <InviteHeader invite={invite} />

        {!error && step !== 'verify' && step !== 'login' && (
          <InviteStepRail step={step} />
        )}

        {/* Sliding panels */}
        <div className="overflow-hidden rounded-lg border border-border bg-surface">
          {error ? (
            <InviteErrorPanel
              error={error}
              invite={invite}
              inviteClosed={flow.inviteClosed}
              onRetry={() => flow.setError(null)}
            />
          ) : step === 'verify' ? (
            <InviteVerifyingPanel />
          ) : step === 'login' ? (
            <InviteLoginPanel token={props.token} onLogin={flow.goToLogin} />
          ) : (
            <div
              className="flex w-full transition-transform duration-300 ease-out"
              style={{ transform: `translateX(-${Math.max(activeIndex, 0) * 100}%)` }}
            >
              <InviteClaimPanel
                invite={invite}
                busy={flow.busy}
                onClaim={flow.handleClaim}
              />
              <InviteConsentPanel
                values={flow}
                setters={flow}
                busy={flow.busy}
                consentComplete={flow.consentComplete}
                onSubmit={flow.handleConsent}
              />
              <InviteDevicePanel
                micStatus={flow.micStatus}
                camStatus={flow.camStatus}
                screenStatus={flow.screenStatus}
                screenRequired={flow.screenRequired}
                screenUnsupported={flow.screenUnsupported}
                deviceReady={flow.deviceReady}
                onMicResult={flow.setMicStatus}
                onOpenCamera={() => flow.setCamModalOpen(true)}
                onTestScreen={() => void flow.handleTestScreen()}
                onNext={() => flow.setStep('ready')}
              />
              <InviteReadyPanel
                consentScreen={flow.consentScreen}
                resume={flow.claim?.resume}
                onStart={() => void flow.startInterview()}
              />
            </div>
          )}
        </div>

        <p className="text-center text-xs text-muted">Powered by TalentLens</p>
      </div>

      <MacScreenPermissionModal
        open={flow.screenModalOpen}
        onClose={() => flow.setScreenModalOpen(false)}
        variant={flow.screenModalVariant}
      />
      <CameraTestModal
        open={flow.camModalOpen}
        onClose={() => flow.setCamModalOpen(false)}
        onResult={flow.setCamStatus}
      />
    </div>
  );
}
