'use client';

import { Check } from '@phosphor-icons/react';
import { useI18n } from '@/lib/i18n';
import { CAMPAIGN_WIZARD_STEPS, type CampaignWizardStep } from '@/hooks/use-campaign-wizard';

const STEP_LABELS: Record<string, string> = {
  basics: 'campaigns.wizardStepBasics',
  suggested: 'campaigns.wizardStepSuggested',
  bank: 'campaigns.wizardStepBank',
  custom: 'campaigns.wizardStepCustom',
  review: 'campaigns.wizardStepReview',
  cvs: 'campaigns.wizardStepCvs',
};

export function WizardStepIndicator({ step }: { step: CampaignWizardStep }) {
  const { t } = useI18n();
  const currentStepIndex = CAMPAIGN_WIZARD_STEPS.indexOf(step);
  return (
    <div className="mt-5 flex items-center gap-0">
      {CAMPAIGN_WIZARD_STEPS.map((s, i) => {
        const isActive = step === s;
        const isComplete = currentStepIndex > i;
        const isUpcoming = currentStepIndex < i;

        return (
          <div key={s} className="flex items-center">
            {/* Connector line */}
            {i > 0 && (
              <div
                className={`h-px w-10 transition-colors ${
                  isComplete || isActive ? 'bg-accent' : 'bg-border'
                }`}
              />
            )}
            {/* Step circle + label */}
            <div className="flex flex-col items-center gap-1.5">
              <div
                className={`flex h-5 w-5 items-center justify-center rounded-full text-[11px] font-semibold transition-colors ${
                  isComplete
                    ? 'bg-accent text-white'
                    : isActive
                      ? 'bg-accent text-white'
                      : 'border border-border text-muted bg-surface-raised'
                }`}
              >
                {isComplete ? (
                  <Check size={10} weight="bold" aria-hidden />
                ) : (
                  <span>{i + 1}</span>
                )}
              </div>
              <span
                className={`text-[11px] font-medium whitespace-nowrap ${
                  isActive
                    ? 'text-foreground'
                    : isUpcoming
                      ? 'text-muted'
                      : 'text-accent'
                }`}
              >
                {t(STEP_LABELS[s] as 'campaigns.wizardStepBasics')}
              </span>
            </div>
          </div>
        );
      })}
    </div>
  );
}
