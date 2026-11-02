'use client';

import { useI18n } from '@/lib/i18n';
import { Button } from '@/components/ui/button';
import { ExpectedAnswerField } from '@/components/expected-answer-field';
import type { useCampaignWizard } from '@/hooks/use-campaign-wizard';
import type { useCampaignQuestionBuilder } from '@/hooks/use-campaign-question-builder';
import { StickyFooterBar } from './wizard-footer';

export function ReviewStep({
  wizard,
  questions,
}: {
  wizard: ReturnType<typeof useCampaignWizard>;
  questions: ReturnType<typeof useCampaignQuestionBuilder>;
}) {
  const { t } = useI18n();
  return (
    <div className="space-y-4">
      <div>
        <h2 className="text-[15px] font-semibold text-foreground">
          {t('campaigns.wizardSelected')} ({questions.selected.length})
        </h2>
        <p className="mt-0.5 text-[13px] text-muted">
          {t('campaigns.wizardReviewIntro')}
        </p>
      </div>
      {questions.selected.length === 0 ? (
        <p className="rounded-lg border border-border bg-surface p-4 text-[13px] text-muted">
          {t('campaigns.wizardNeedQuestion')}
        </p>
      ) : (
        <ol className="space-y-2">
          {questions.selected.map((q, index) => (
            <li
              key={`${q.question_bank_item_id ?? 'custom'}-${index}`}
              className="rounded-md border border-border-subtle bg-surface p-3"
            >
              <div className="flex items-start gap-2">
                <span className="shrink-0 font-mono text-[11px] text-accent">
                  {String(index + 1).padStart(2, '0')}
                </span>
                <div className="min-w-0 flex-1">
                  <p className="text-[13px] leading-snug whitespace-pre-wrap">
                    {q.question_text}
                  </p>
                  {q.question_bank_item_id && (
                    <p className="mt-0.5 text-[11px] text-muted">
                      {t('campaigns.questionTextReadonly')}
                    </p>
                  )}
                </div>
              </div>
              <ExpectedAnswerField
                compact
                className="mt-2 space-y-1"
                value={q.expected_answer}
                onChange={(value) => questions.updateExpectedAnswer(index, value)}
                label={
                  q.expected_answer.trim()
                    ? t('campaigns.expectedAnswerCampaign')
                    : `${t('campaigns.expectedAnswerCampaign')} · ${t('campaigns.expectedAnswerEmpty')}`
                }
                hint={t('campaigns.expectedAnswerCampaignHint')}
                placeholder={t('campaigns.expectedAnswerPlaceholder')}
                ariaLabel={`${t('campaigns.expectedAnswerCampaign')} ${index + 1}`}
              />
              <div className="mt-2 flex flex-wrap gap-1">
                <Button
                  variant="secondary"
                  size="sm"
                  onClick={() => questions.moveQuestion(index, -1)}
                  disabled={index === 0}
                >
                  {t('campaigns.wizardMoveUp')}
                </Button>
                <Button
                  variant="secondary"
                  size="sm"
                  onClick={() => questions.moveQuestion(index, 1)}
                  disabled={index === questions.selected.length - 1}
                >
                  {t('campaigns.wizardMoveDown')}
                </Button>
                <Button
                  variant="secondary"
                  size="sm"
                  onClick={() => questions.removeQuestion(index)}
                >
                  {t('campaigns.wizardRemove')}
                </Button>
              </div>
            </li>
          ))}
        </ol>
      )}
      <StickyFooterBar
        status={t('campaigns.wizardSelectedSoFar', { count: questions.selected.length })}
      >
        <Button variant="secondary" onClick={() => wizard.setStep('custom')}>
          {t('common.previous')}
        </Button>
        <Button
          disabled={wizard.saving}
          loading={wizard.saving}
          onClick={() => void questions.saveQuestions()}
        >
          {t('common.next')}
        </Button>
      </StickyFooterBar>
    </div>
  );
}
