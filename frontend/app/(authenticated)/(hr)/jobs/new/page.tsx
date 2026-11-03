'use client';

import Link from 'next/link';
import { useI18n } from '@/lib/i18n';
import {
  QUESTION_PHASE_STEPS,
  useCampaignWizard,
} from '@/hooks/use-campaign-wizard';
import { useCampaignQuestionBuilder } from '@/hooks/use-campaign-question-builder';
import { useCampaignCvImport } from '@/hooks/use-campaign-cv-import';
import { QuestionBankBrowser } from '@/components/question-bank-browser';
import { CampaignRecommendPanel } from '@/components/campaign-recommend-panel';
import { WizardStepNav } from '@/features/campaigns/wizard/wizard-footer';
import { WizardStepIndicator } from '@/features/campaigns/wizard/wizard-step-indicator';
import { BasicsStep } from '@/features/campaigns/wizard/basics-step';
import { CustomQuestionStep } from '@/features/campaigns/wizard/custom-question-step';
import { ReviewStep } from '@/features/campaigns/wizard/review-step';
import { CvImportStep } from '@/features/campaigns/wizard/cv-import-step';

export default function NewCampaignPage() {
  const { t } = useI18n();

  const wizard = useCampaignWizard();
  const questions = useCampaignQuestionBuilder({
    campaignId: wizard.campaignId,
    language: wizard.language,
    enabled: QUESTION_PHASE_STEPS.includes(wizard.step),
    setSaving: wizard.setSaving,
    onQuestionsSaved: (batchId) => {
      wizard.setBatchId(batchId);
      wizard.setStep('cvs');
    },
  });
  const cvImport = useCampaignCvImport({
    campaignId: wizard.campaignId,
    batchId: wizard.batchId,
    enabled: wizard.step === 'cvs',
  });

  return (
    <div className="space-y-8 pb-24">
      {/* Page header */}
      <div>
        <Link
          href="/jobs"
          className="text-[11px] font-medium uppercase tracking-widest text-muted transition-colors hover:text-accent"
        >
          ← {t('campaigns.title')}
        </Link>
        <h1 className="mt-2 text-[20px] font-semibold tracking-tight text-foreground">
          {t('campaigns.create')}
        </h1>

        <WizardStepIndicator step={wizard.step} />
      </div>

      {/* Step 1: Basics. Fields stay in a readable 2-column grid on wide
          screens, but the step itself takes the full page width like every
          other step — no artificial narrow column. */}
      {wizard.step === 'basics' && <BasicsStep wizard={wizard} />}

      {/* Question selection is a step-by-step sub-flow, not one crammed
          screen: Suggested -> Question bank -> Custom -> Review & order.
          Each screen keeps a running selected-count so HR always knows
          where they stand without seeing the full list until Review. */}

      {/* Step 2a: Suggested questions from the JD match */}
      {wizard.step === 'suggested' && (
        <div className="space-y-4">
          <p className="text-[13px] text-muted">{t('campaigns.wizardSuggestedIntro')}</p>
          <CampaignRecommendPanel
            sections={questions.sections}
            recommended={questions.recommended}
            reason={questions.reason}
            coverage={questions.coverage}
            meta={questions.meta}
            language={wizard.language}
            selectedBankIds={questions.selectedBankIds}
            onToggle={questions.toggleRecommended}
            onToggleMany={questions.toggleRecommendedMany}
          />
          <WizardStepNav
            selectedCount={questions.selected.length}
            onBack={() => wizard.setStep('basics')}
            onNext={() => wizard.setStep('bank')}
            nextLabel={t('campaigns.wizardContinueToBank')}
          />
        </div>
      )}

      {/* Step 2b: Browse the full system question bank. Full-page (no inner
          scroll box) so search/filter results are easy to scan — the page
          itself scrolls instead of a cramped fixed-height list. */}
      {wizard.step === 'bank' && (
        <div className="space-y-4">
          <p className="text-[13px] text-muted">{t('campaigns.wizardBankIntro')}</p>
          <QuestionBankBrowser
            language={wizard.language}
            selectedIds={questions.selectedBankIds}
            onToggle={questions.toggleBankItem}
            maxHeightClassName=""
            pageSize={15}
            initialHrGroup={questions.initialHrGroup}
          />
          <WizardStepNav
            selectedCount={questions.selected.length}
            onBack={() => wizard.setStep('suggested')}
            onNext={() => wizard.setStep('custom')}
            nextLabel={t('campaigns.wizardContinueToCustom')}
          />
        </div>
      )}

      {/* Step 2c: Write a custom question. Only the campaign's chosen
          interview language is shown — the wizard already locked that
          choice on step 1. */}
      {wizard.step === 'custom' && (
        <CustomQuestionStep wizard={wizard} questions={questions} />
      )}

      {/* Step 2d: Review, reorder, and save the final question set */}
      {wizard.step === 'review' && <ReviewStep wizard={wizard} questions={questions} />}

      {/* Step 3: CVs */}
      {wizard.step === 'cvs' && wizard.campaignId && (
        <CvImportStep wizard={wizard} cvImport={cvImport} />
      )}
    </div>
  );
}
