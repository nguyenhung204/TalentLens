'use client';

import { useI18n } from '@/lib/i18n';
import { Button } from '@/components/ui/button';
import { AiProposedQuestionsPanel } from '@/components/ai-proposed-questions-panel';
import type { useCampaignWizard } from '@/hooks/use-campaign-wizard';
import type { useCampaignQuestionBuilder } from '@/hooks/use-campaign-question-builder';
import { WizardStepNav } from './wizard-footer';

export function CustomQuestionStep({
  wizard,
  questions,
}: {
  wizard: ReturnType<typeof useCampaignWizard>;
  questions: ReturnType<typeof useCampaignQuestionBuilder>;
}) {
  const { t } = useI18n();
  return (
    <div className="space-y-4">
      <p className="text-[13px] text-muted">{t('campaigns.wizardCustomIntro')}</p>

      <AiProposedQuestionsPanel
        proposals={questions.aiProposals}
        loading={questions.loadingAiProposals}
        remainingChanges={questions.remainingProposeChanges}
        maxChanges={questions.maxProposeChanges}
        onRequestProposals={() => void questions.requestAiProposals()}
        onApply={questions.applyAiProposedQuestion}
        onAddDirect={questions.addAiProposedQuestionDirectly}
      />

      <div className="space-y-3 rounded-lg border border-border bg-surface p-5">
        <div className="grid grid-cols-1 gap-3 lg:grid-cols-2">
          {wizard.language === 'vi' ? (
            <>
              <textarea
                className="field-control"
                rows={4}
                placeholder={t('campaigns.wizardCustomVi')}
                value={questions.customVi}
                onChange={(e) => questions.setCustomVi(e.target.value)}
              />
              <textarea
                className="field-control"
                rows={4}
                placeholder={t('campaigns.wizardCustomAnswerVi')}
                value={questions.customAnswerVi}
                onChange={(e) => questions.setCustomAnswerVi(e.target.value)}
              />
            </>
          ) : (
            <>
              <textarea
                className="field-control"
                rows={4}
                placeholder={t('campaigns.wizardCustomEn')}
                value={questions.customEn}
                onChange={(e) => questions.setCustomEn(e.target.value)}
              />
              <textarea
                className="field-control"
                rows={4}
                placeholder={t('campaigns.wizardCustomAnswerEn')}
                value={questions.customAnswerEn}
                onChange={(e) => questions.setCustomAnswerEn(e.target.value)}
              />
            </>
          )}
        </div>
        <Button variant="secondary" onClick={questions.addCustomQuestion}>
          {t('campaigns.wizardAddCustom')}
        </Button>
      </div>
      <WizardStepNav
        selectedCount={questions.selected.length}
        onBack={() => wizard.setStep('bank')}
        onNext={() => wizard.setStep('review')}
        nextLabel={t('campaigns.wizardContinueToReview')}
      />
    </div>
  );
}
