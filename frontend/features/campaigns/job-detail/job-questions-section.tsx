'use client';

import { useI18n } from '@/lib/i18n';
import { QuestionBankBrowser } from '@/components/question-bank-browser';
import { ExpectedAnswerField } from '@/components/expected-answer-field';
import { AiProposedQuestionsPanel } from '@/components/ai-proposed-questions-panel';
import { Button } from '@/components/ui/button';
import type { CampaignDetail } from '@/features/campaigns/types';
import type { JobQuestionsState } from './use-job-questions';

export function JobQuestionsSection({
  campaign,
  sentInviteCount,
  state,
  onSave,
  onClose,
}: {
  campaign: CampaignDetail;
  sentInviteCount: number;
  state: JobQuestionsState;
  onSave: () => void;
  onClose: () => void;
}) {
  const { t } = useI18n();
  const {
    questions,
    questionsDirty,
    savingQuestions,
    newQuestionText,
    setNewQuestionText,
    newExpectedAnswer,
    setNewExpectedAnswer,
    aiProposals,
    loadingAiProposals,
    remainingProposeChanges,
    maxProposeChanges,
    showQuestionEditor,
    setShowQuestionEditor,
    addCustomQuestion,
    requestAiProposals,
    applyAiProposedQuestion,
    addAiProposedQuestionDirectly,
    toggleBankItem,
    removeQuestion,
    moveQuestion,
    updateExpectedAnswer,
  } = state;

  return (
    <section id="questions" className="border-t border-border py-6">
      <div className="mb-5 flex items-baseline justify-between gap-4">
        <div>
          <h2 className="text-[11px] font-medium uppercase tracking-widest text-muted">
            {t('campaigns.questionsSection')}
          </h2>
          {sentInviteCount > 0 && (
            <p className="mt-1 text-[12px] text-warning">
              {t('campaigns.questionsFrozenNote').replace('{count}', String(sentInviteCount))}
            </p>
          )}
        </div>
      </div>

      {!showQuestionEditor ? (
        <div className="space-y-4">
          {questions.length === 0 ? (
            <p className="text-[13px] text-muted">{t('campaigns.wizardNeedQuestion')}</p>
          ) : (
            <ol className="space-y-2">
              {questions.map((q, index) => (
                <li
                  key={`${q.id ?? 'ro'}-${index}`}
                  className="rounded-md border border-border-subtle bg-surface p-3.5 space-y-2"
                >
                  <p className="text-[14px] leading-snug">
                    <span className="mr-2 font-mono text-[11px] text-accent">
                      {String(index + 1).padStart(2, '0')}
                    </span>
                    {q.question_text}
                  </p>
                  <ExpectedAnswerField
                    readOnly
                    compact
                    value={q.expected_answer}
                    label={t('campaigns.expectedAnswerCampaign')}
                    hint={t('campaigns.expectedAnswerCampaignHint')}
                  />
                </li>
              ))}
            </ol>
          )}
          <Button onClick={() => setShowQuestionEditor(true)}>
            {t('campaigns.editQuestions')}
          </Button>
        </div>
      ) : (
        <>
          <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
            <p className={`text-[12px] font-medium ${questionsDirty ? 'text-warning' : 'text-muted'}`}>
              {questionsDirty ? t('campaigns.questionsUnsaved') : t('campaigns.questionsSavedStatus')}
            </p>
            <Button variant="secondary" size="sm" onClick={onClose}>
              {t('common.close')}
            </Button>
          </div>

          {questions.length === 0 ? (
            <p className="text-[13px] text-muted">{t('campaigns.wizardNeedQuestion')}</p>
          ) : (
            <ol className="space-y-2">
              {questions.map((q, index) => (
                <li
                  key={`${q.id ?? 'new'}-${index}`}
                  className="rounded-md border border-border-subtle bg-surface p-3.5"
                >
                  <div className="flex items-start gap-3">
                    <span className="mt-0.5 shrink-0 font-mono text-[11px] text-accent">
                      {String(index + 1).padStart(2, '0')}
                    </span>
                    <div className="min-w-0 flex-1 space-y-2">
                      <p className="text-[14px] leading-snug whitespace-pre-wrap">
                        {q.question_text}
                      </p>
                      {q.question_bank_item_id && (
                        <p className="text-[11px] text-muted">
                          {t('campaigns.questionTextReadonly')}
                        </p>
                      )}
                      <ExpectedAnswerField
                        value={q.expected_answer}
                        onChange={(value) => updateExpectedAnswer(index, value)}
                        label={t('campaigns.expectedAnswerCampaign')}
                        hint={t('campaigns.expectedAnswerCampaignHint')}
                        placeholder={t('campaigns.expectedAnswerPlaceholder')}
                        ariaLabel={`${t('campaigns.expectedAnswerCampaign')} ${index + 1}`}
                      />
                    </div>
                    <div className="flex shrink-0 flex-col gap-1">
                      <Button
                        variant="secondary"
                        size="sm"
                        disabled={index === 0}
                        onClick={() => moveQuestion(index, -1)}
                      >
                        {t('campaigns.wizardMoveUp')}
                      </Button>
                      <Button
                        variant="secondary"
                        size="sm"
                        disabled={index === questions.length - 1}
                        onClick={() => moveQuestion(index, 1)}
                      >
                        {t('campaigns.wizardMoveDown')}
                      </Button>
                      <Button variant="secondary" size="sm" onClick={() => removeQuestion(index)}>
                        {t('campaigns.wizardRemove')}
                      </Button>
                    </div>
                  </div>
                </li>
              ))}
            </ol>
          )}

          <div className="mt-4 rounded-md border border-border-subtle bg-surface p-4 space-y-3">
            <div>
              <h3 className="text-[13px] font-medium">{t('campaigns.wizardBrowseBank')}</h3>
              <p className="mt-0.5 text-[12px] text-muted">{t('campaigns.wizardBrowseHint')}</p>
            </div>
            <QuestionBankBrowser
              language={campaign?.language_preference === 'vi' ? 'vi' : 'en'}
              selectedIds={
                new Set(
                  questions
                    .map((q) => q.question_bank_item_id)
                    .filter((qid): qid is string => Boolean(qid)),
                )
              }
              onToggle={toggleBankItem}
              maxHeightClassName=""
              pageSize={15}
            />
          </div>

          <div className="mt-4">
            <AiProposedQuestionsPanel
              proposals={aiProposals}
              loading={loadingAiProposals}
              remainingChanges={remainingProposeChanges}
              maxChanges={maxProposeChanges}
              onRequestProposals={() => void requestAiProposals()}
              onApply={applyAiProposedQuestion}
              onAddDirect={addAiProposedQuestionDirectly}
            />
          </div>

          <div className="mt-4 grid grid-cols-1 gap-2 sm:grid-cols-2">
            <input
              className="field-control"
              value={newQuestionText}
              onChange={(e) => setNewQuestionText(e.target.value)}
              placeholder={t('campaigns.wizardCustomEn')}
            />
            <input
              className="field-control"
              value={newExpectedAnswer}
              onChange={(e) => setNewExpectedAnswer(e.target.value)}
              placeholder={t('campaigns.wizardCustomAnswerEn')}
            />
          </div>
          <div className="mt-2 flex flex-wrap gap-2">
            <Button variant="secondary" onClick={addCustomQuestion}>
              {t('campaigns.wizardAddCustom')}
            </Button>
          </div>

          {/* Sticky save bar */}
          <div className="sticky bottom-3 z-10 -mx-1 mt-4 rounded-lg border border-border bg-surface-overlay/95 px-4 py-3 shadow-lg backdrop-blur-sm">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <p className={`text-[12px] font-medium ${questionsDirty ? 'text-warning' : 'text-muted'}`}>
                {questionsDirty ? t('campaigns.questionsUnsaved') : t('campaigns.questionsSavedStatus')}
              </p>
              <Button
                disabled={savingQuestions || !questionsDirty}
                loading={savingQuestions}
                onClick={onSave}
              >
                {t('campaigns.saveQuestions')}
              </Button>
            </div>
          </div>
        </>
      )}
    </section>
  );
}
