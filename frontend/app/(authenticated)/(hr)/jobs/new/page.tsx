'use client';

import { useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { Check } from '@phosphor-icons/react';
import { useI18n } from '@/lib/i18n';
import { CvProfilePreview } from '@/components/cv-profile-preview';
import { RowActionsMenu } from '@/components/row-actions-menu';
import { ImportStatusBadge } from '@/components/import-status-badge';
import { showToast } from '@/components/toast-stack';
import { MAX_BULK_CV_FILES } from '@/lib/cv-import';
import {
  CAMPAIGN_WIZARD_STEPS,
  QUESTION_PHASE_STEPS,
  useCampaignWizard,
} from '@/hooks/use-campaign-wizard';
import { useCampaignQuestionBuilder } from '@/hooks/use-campaign-question-builder';
import { useCampaignCvImport } from '@/hooks/use-campaign-cv-import';
import { QuestionBankBrowser } from '@/components/question-bank-browser';
import { CampaignRecommendPanel } from '@/components/campaign-recommend-panel';
import { ExpectedAnswerField } from '@/components/expected-answer-field';
import { AiProposedQuestionsPanel } from '@/components/ai-proposed-questions-panel';
import { Button } from '@/components/ui/button';
import { MarkdownEditor } from '@/components/markdown-editor';

/**
 * Floating action dock shared by every wizard step. Pinned to a fixed
 * screen position (not `sticky`, which only "catches" once scrolled
 * content pushes it there — on short steps it never does, so it renders
 * mid-page instead). Fixed positioning keeps it glued to the same spot on
 * every step regardless of how much content is above it, at a fixed width
 * so it never balloons or shrinks to a blob depending on children count.
 */
function StickyFooterBar({
  status,
  children,
}: {
  /** Optional contextual text on the left (e.g. selected-count). */
  status?: React.ReactNode;
  children: React.ReactNode;
}) {
  return (
    <div className="pointer-events-none fixed inset-x-0 bottom-6 z-30 flex justify-center px-4">
      <div className="pointer-events-auto flex w-full max-w-xl items-center justify-between gap-4 rounded-2xl border border-border bg-surface-overlay/95 py-2.5 pl-4 pr-2.5 shadow-lg shadow-black/10 backdrop-blur-md">
        <span className="min-w-0 truncate text-[12px] text-muted tabular-nums">
          {status}
        </span>
        <div className="flex shrink-0 items-center gap-2">{children}</div>
      </div>
    </div>
  );
}

/**
 * Shared back/next footer for the question-selection sub-steps (suggested,
 * bank, custom). Shows a running selected-count so HR always knows where
 * they stand without needing to see the full list until Review.
 */
function WizardStepNav({
  selectedCount,
  onBack,
  onNext,
  nextLabel,
}: {
  selectedCount: number;
  onBack: () => void;
  onNext: () => void;
  nextLabel: string;
}) {
  const { t } = useI18n();
  return (
    <StickyFooterBar status={t('campaigns.wizardSelectedSoFar', { count: selectedCount })}>
      <Button variant="secondary" onClick={onBack}>
        {t('common.previous')}
      </Button>
      <Button onClick={onNext}>{nextLabel}</Button>
    </StickyFooterBar>
  );
}

const STEP_LABELS: Record<string, string> = {
  basics: 'campaigns.wizardStepBasics',
  suggested: 'campaigns.wizardStepSuggested',
  bank: 'campaigns.wizardStepBank',
  custom: 'campaigns.wizardStepCustom',
  review: 'campaigns.wizardStepReview',
  cvs: 'campaigns.wizardStepCvs',
};

export default function NewCampaignPage() {
  const { t } = useI18n();
  const router = useRouter();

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

  const currentStepIndex = CAMPAIGN_WIZARD_STEPS.indexOf(wizard.step);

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

        {/* Step indicator */}
        <div className="mt-5 flex items-center gap-0">
          {CAMPAIGN_WIZARD_STEPS.map((s, i) => {
            const isActive = wizard.step === s;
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
      </div>

      {/* Step 1: Basics. Fields stay in a readable 2-column grid on wide
          screens, but the step itself takes the full page width like every
          other step — no artificial narrow column. */}
      {wizard.step === 'basics' && (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void wizard.createCampaign();
          }}
        >
          <div className="grid grid-cols-1 gap-5 lg:grid-cols-2">
            <div>
              <label
                htmlFor="campaign-title"
                className="mb-1.5 block text-[12px] font-medium uppercase tracking-wide text-muted"
              >
                {t('campaigns.fieldTitle')}
              </label>
              <input
                id="campaign-title"
                className="field-control"
                value={wizard.title}
                onChange={(e) => wizard.setTitle(e.target.value)}
                required
              />
            </div>
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <div>
                <label
                  htmlFor="campaign-language"
                  className="mb-1.5 block text-[12px] font-medium uppercase tracking-wide text-muted"
                >
                  {t('campaigns.fieldLanguage')}
                </label>
                <select
                  id="campaign-language"
                  className="field-control"
                  value={wizard.language}
                  onChange={(e) => wizard.setLanguage(e.target.value as 'en' | 'vi')}
                >
                  <option value="vi">Tiếng Việt</option>
                  <option value="en">English</option>
                </select>
              </div>
              <div>
                <label
                  htmlFor="campaign-expires"
                  className="mb-1.5 block text-[12px] font-medium uppercase tracking-wide text-muted"
                >
                  {t('campaigns.expires')}
                </label>
                <input
                  id="campaign-expires"
                  type="datetime-local"
                  className="field-control"
                  value={wizard.expiresAt}
                  onChange={(e) => wizard.setExpiresAt(e.target.value)}
                  required
                />
              </div>
            </div>
            <div className="lg:col-span-2 space-y-2">
              <div className="flex items-center justify-between pb-1">
                <label
                  htmlFor="campaign-jd"
                  className="block text-[12px] font-medium uppercase tracking-wide text-muted"
                >
                  {t('campaigns.wizardJd')}
                </label>
              </div>
              <MarkdownEditor
                value={wizard.jdText}
                onChange={wizard.setJdText}
                placeholder={t('campaigns.fieldJdPlaceholder')}
                minHeight="16rem"
              />
              {/* Hidden input keeps the required constraint for native form validation */}
              <input
                id="campaign-jd"
                type="text"
                className="sr-only"
                value={wizard.jdText}
                onChange={() => void 0}
                required
                tabIndex={-1}
                aria-hidden
              />
              <p className="text-[11px] text-muted">
                {t('campaigns.fieldJdHint')}
              </p>
            </div>
          </div>
          <StickyFooterBar status={t('campaigns.wizardStepBasics')}>
            <Button type="submit" disabled={wizard.saving} loading={wizard.saving}>
              {t('common.next')}
            </Button>
          </StickyFooterBar>
        </form>
      )}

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
          interview language is shown here — the wizard already locked that
          choice on step 1, so asking for both EN and VI again would be
          redundant and confusing. Full width like every other step, with
          the question/answer fields laid out side by side on wide screens
          instead of being boxed into a narrow column. */}
      {wizard.step === 'custom' && (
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
      )}

      {/* Step 2d: Review, reorder, and save the final question set */}
      {wizard.step === 'review' && (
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
      )}

      {/* Step 3: CVs */}
      {wizard.step === 'cvs' && wizard.campaignId && (
        <div className="space-y-6">
          <section className="space-y-4">
            <div>
              <h2 className="text-[11px] font-medium uppercase tracking-widest text-muted">
                {t('campaigns.bulkImport')}
              </h2>
              <p className="mt-1 text-[12px] text-muted">
                {t('campaigns.bulkImportHint', { max: MAX_BULK_CV_FILES })}
              </p>
            </div>
            <label
              className={`flex min-h-32 cursor-pointer flex-col items-center justify-center rounded-lg border-2 border-dashed border-border px-4 py-8 text-center text-[13px] text-muted transition-colors hover:border-accent/50 hover:text-foreground ${cvImport.uploading ? 'pointer-events-none opacity-50' : ''}`}
              onDragOver={(e) => e.preventDefault()}
              onDrop={(e) => {
                e.preventDefault();
                if (e.dataTransfer.files.length) void cvImport.uploadFiles(e.dataTransfer.files);
              }}
            >
              {cvImport.uploading ? t('campaigns.cvUploading') : t('campaigns.bulkDrop')}
              <input
                type="file"
                accept="application/pdf,.pdf"
                multiple
                className="sr-only"
                disabled={cvImport.uploading || !wizard.batchId}
                onChange={(e) => {
                  if (e.target.files?.length) void cvImport.uploadFiles(e.target.files);
                  e.target.value = '';
                }}
              />
            </label>
          </section>

          {cvImport.importItems.length > 0 && (
            <section className="overflow-x-auto rounded-lg border border-border">
              <div className="border-b border-border px-4 py-3">
                <h2 className="text-[11px] font-medium uppercase tracking-widest text-muted">
                  {t('campaigns.importStatus')}
                </h2>
              </div>
              <table className="w-full min-w-[640px] table-fixed text-[13px]">
                <thead className="border-b border-border">
                  <tr>
                    {([
                      ['file', 'campaigns.importColFile', 'w-[22%]'],
                      ['profile', 'campaigns.importColProfile', 'w-[40%]'],
                      ['status', 'campaigns.importStatus', 'w-[18%]'],
                      ['actions', 'common.actions', 'w-[20%]'],
                    ] as const).map(([key, labelKey, width]) => (
                      <th
                        key={key}
                        className={`px-4 py-2.5 text-left text-[11px] font-medium uppercase tracking-widest text-muted ${width}`}
                      >
                        {t(labelKey)}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {cvImport.importItems.map((item) => (
                    <tr key={item.id} className="border-b border-border-subtle align-top last:border-0">
                      <td className="px-4 py-3 text-[12px] break-words text-muted">
                        {item.original_filename ?? '-'}
                      </td>
                      <td className="min-w-0 px-4 py-3">
                        {cvImport.editItem?.id === item.id ? (
                          <div className="space-y-1.5">
                            <input className="field-control h-8 px-2 text-[12px]" value={cvImport.editEmail} onChange={(e) => cvImport.setEditEmail(e.target.value)} placeholder={t('campaigns.importEmail')} />
                            <input className="field-control h-8 px-2 text-[12px]" value={cvImport.editName} onChange={(e) => cvImport.setEditName(e.target.value)} placeholder={t('campaigns.importFullName')} />
                            <input className="field-control h-8 px-2 text-[12px]" value={cvImport.editPhone} onChange={(e) => cvImport.setEditPhone(e.target.value)} placeholder={t('campaigns.importPhone')} />
                            <div className="flex gap-1.5 pt-0.5">
                              <Button
                                size="sm"
                                disabled={cvImport.savingItemId === item.id}
                                loading={cvImport.savingItemId === item.id}
                                onClick={() => void cvImport.saveImportDraft(item)}
                              >
                                {t('common.save')}
                              </Button>
                              <Button variant="secondary" size="sm" onClick={() => cvImport.cancelEdit()}>
                                {t('common.cancel')}
                              </Button>
                            </div>
                          </div>
                        ) : (
                          <div className="min-w-0 text-[12px]">
                            <div className="break-words text-foreground">{item.extracted_full_name ?? '-'}</div>
                            <div className="break-all text-muted">{item.extracted_email ?? '-'}</div>
                            {item.extracted_skills?.length > 0 && (
                              <div className="mt-1 break-words text-muted">
                                {item.extracted_skills.slice(0, 5).join(', ')}
                              </div>
                            )}
                            <CvProfilePreview
                              preview={item.structured_preview}
                              href={wizard.campaignId ? `/jobs/${wizard.campaignId}/imports/${item.id}` : '#'}
                            />
                          </div>
                        )}
                      </td>
                      <td className="px-4 py-3">
                        <ImportStatusBadge status={item.status} label={cvImport.importStatusLabel(item.status)} />
                      </td>
                      <td className="px-4 py-3">
                        <div className="flex items-center gap-1">
                          {['ready', 'needs_review', 'duplicate'].includes(item.status) && (
                            <Button size="sm" onClick={() => void cvImport.confirmImportItem(item)}>
                              {t('campaigns.importConfirm')}
                            </Button>
                          )}
                          {item.status !== 'confirmed' && (
                            <RowActionsMenu
                              ariaLabel={t('common.moreActions')}
                              actions={[
                                ...(['ready', 'needs_review', 'duplicate'].includes(item.status)
                                  ? [{ label: t('campaigns.importEdit'), onSelect: () => cvImport.startEdit(item) }]
                                  : []),
                                {
                                  label: cvImport.deletingItemId === item.id ? t('common.deleting') : t('common.delete'),
                                  destructive: true,
                                  disabled: cvImport.deletingItemId === item.id,
                                  onSelect: () => void cvImport.removeImportItem(item),
                                },
                              ]}
                            />
                          )}
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </section>
          )}

          <StickyFooterBar
            status={t('campaigns.wizardCvsSoFar', { count: cvImport.importItems.length })}
          >
            <Button
              onClick={() => {
                showToast(t('campaigns.draftSavedToast'), 'info');
                router.push(`/jobs/${wizard.campaignId}`);
              }}
            >
              {t('campaigns.wizardFinish')}
            </Button>
          </StickyFooterBar>
        </div>
      )}
    </div>
  );
}
