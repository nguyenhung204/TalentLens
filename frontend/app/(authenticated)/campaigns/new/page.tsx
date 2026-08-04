'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useI18n } from '@/lib/i18n';
import { CvProfilePreview } from '@/components/cv-profile-preview';
import { RowActionsMenu } from '@/components/row-actions-menu';
import { ImportStatusBadge } from '@/components/import-status-badge';
import {
  CAMPAIGN_WIZARD_STEPS,
  useCampaignWizard,
} from '@/hooks/use-campaign-wizard';
import { useCampaignQuestionBuilder } from '@/hooks/use-campaign-question-builder';
import { useCampaignCvImport } from '@/hooks/use-campaign-cv-import';
import { QuestionBankBrowser } from '@/components/question-bank-browser';
import { CampaignRecommendPanel } from '@/components/campaign-recommend-panel';
import { ExpectedAnswerField } from '@/components/expected-answer-field';

export default function NewCampaignPage() {
  const { t } = useI18n();
  const router = useRouter();
  const inputClass = 'field-control';

  const wizard = useCampaignWizard();
  const questions = useCampaignQuestionBuilder({
    campaignId: wizard.campaignId,
    language: wizard.language,
    enabled: wizard.step === 'questions',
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
    <div className="space-y-6">
      <div>
        <Link href="/campaigns" className="text-xs text-muted hover:text-accent">
          ← {t('campaigns.title')}
        </Link>
        <h1 className="mt-1 text-lg font-semibold">{t('campaigns.create')}</h1>
        <div className="mt-3 flex gap-2 text-xs">
          {CAMPAIGN_WIZARD_STEPS.map((s, i) => (
            <span
              key={s}
              className={`rounded-full px-3 py-1 font-medium ${
                wizard.step === s
                  ? 'bg-accent text-white'
                  : CAMPAIGN_WIZARD_STEPS.indexOf(wizard.step) > i
                    ? 'bg-accent/15 text-accent'
                    : 'bg-muted/10 text-muted'
              }`}
            >
              {s === 'basics'
                ? t('campaigns.wizardStepBasics')
                : s === 'questions'
                  ? t('campaigns.wizardStepQuestions')
                  : t('campaigns.wizardStepCvs')}
            </span>
          ))}
        </div>
      </div>

      {wizard.step === 'basics' && (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void wizard.createCampaign();
          }}
          className="rounded-lg border border-border bg-surface p-5 space-y-4"
        >
          <div>
            <label htmlFor="campaign-title" className="text-sm font-medium mb-1.5 block">
              {t('campaigns.fieldTitle')}
            </label>
            <input
              id="campaign-title"
              className={inputClass}
              value={wizard.title}
              onChange={(e) => wizard.setTitle(e.target.value)}
              required
            />
          </div>
          <div>
            <label htmlFor="campaign-jd" className="text-sm font-medium mb-1.5 block">
              {t('campaigns.fieldJd')}
            </label>
            <textarea
              id="campaign-jd"
              className={`${inputClass} min-h-40`}
              value={wizard.jdText}
              onChange={(e) => wizard.setJdText(e.target.value)}
              required
            />
          </div>
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <div>
              <label htmlFor="campaign-language" className="text-sm font-medium mb-1.5 block">
                {t('campaigns.fieldLanguage')}
              </label>
              <select
                id="campaign-language"
                className={inputClass}
                value={wizard.language}
                onChange={(e) => wizard.setLanguage(e.target.value as 'en' | 'vi')}
              >
                <option value="vi">Tiếng Việt</option>
                <option value="en">English</option>
              </select>
            </div>
            <div>
              <label htmlFor="campaign-expires" className="text-sm font-medium mb-1.5 block">
                {t('campaigns.expires')}
              </label>
              <input
                id="campaign-expires"
                type="datetime-local"
                className={inputClass}
                value={wizard.expiresAt}
                onChange={(e) => wizard.setExpiresAt(e.target.value)}
                required
              />
            </div>
          </div>
          <button type="submit" disabled={wizard.saving} className="btn btn-primary">
            {wizard.saving ? t('common.loading') : t('common.next')}
          </button>
        </form>
      )}

      {wizard.step === 'questions' && (
        <div className="space-y-6">
          <div className="grid gap-6 xl:grid-cols-[minmax(0,1fr)_22rem]">
            <div className="min-w-0 space-y-4">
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

              <details className="rounded-lg border border-border bg-surface p-5">
                <summary className="cursor-pointer text-sm font-medium">
                  {t('campaigns.recommend.moreOptions')}
                </summary>
                <p className="mt-1 text-xs text-muted">
                  {t('campaigns.recommend.moreOptionsHint')}
                </p>
                <div className="mt-4 space-y-5">
                  <div className="space-y-2">
                    <h3 className="text-sm font-medium">
                      {t('campaigns.wizardBrowseBank')}
                    </h3>
                    <QuestionBankBrowser
                      language={wizard.language}
                      selectedIds={questions.selectedBankIds}
                      onToggle={questions.toggleBankItem}
                      maxHeightClassName="max-h-72"
                      pageSize={25}
                      initialHrGroup={questions.initialHrGroup}
                    />
                  </div>
                  <div className="space-y-3">
                    <h3 className="text-sm font-medium">
                      {t('campaigns.wizardCustom')}
                    </h3>
                    <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
                      <textarea
                        className={inputClass}
                        rows={2}
                        placeholder={t('campaigns.wizardCustomEn')}
                        value={questions.customEn}
                        onChange={(e) => questions.setCustomEn(e.target.value)}
                      />
                      <textarea
                        className={inputClass}
                        rows={2}
                        placeholder={t('campaigns.wizardCustomVi')}
                        value={questions.customVi}
                        onChange={(e) => questions.setCustomVi(e.target.value)}
                      />
                      <textarea
                        className={inputClass}
                        rows={2}
                        placeholder={t('campaigns.wizardCustomAnswerEn')}
                        value={questions.customAnswerEn}
                        onChange={(e) =>
                          questions.setCustomAnswerEn(e.target.value)
                        }
                      />
                      <textarea
                        className={inputClass}
                        rows={2}
                        placeholder={t('campaigns.wizardCustomAnswerVi')}
                        value={questions.customAnswerVi}
                        onChange={(e) =>
                          questions.setCustomAnswerVi(e.target.value)
                        }
                      />
                    </div>
                    <button
                      type="button"
                      onClick={questions.addCustomQuestion}
                      className="btn btn-secondary"
                    >
                      {t('campaigns.wizardAddCustom')}
                    </button>
                  </div>
                </div>
              </details>
            </div>

            <aside className="xl:sticky xl:top-20 xl:self-start">
              <section className="rounded-lg border border-border bg-surface p-4 space-y-3">
                <div>
                  <h2 className="text-sm font-semibold">
                    {t('campaigns.wizardSelected')} ({questions.selected.length})
                  </h2>
                  <p className="mt-0.5 text-xs text-muted">
                    {t('campaigns.recommend.selectedHint')}
                  </p>
                </div>
                {questions.selected.length === 0 ? (
                  <p className="text-sm text-muted">
                    {t('campaigns.wizardNeedQuestion')}
                  </p>
                ) : (
                  <ol className="max-h-[min(28rem,55vh)] space-y-2 overflow-y-auto">
                    {questions.selected.map((q, index) => (
                      <li
                        key={`${q.question_bank_item_id ?? 'custom'}-${index}`}
                        className="rounded-md border border-border-subtle p-2.5"
                      >
                        <div className="flex items-start gap-2">
                          <span className="w-5 shrink-0 text-xs text-muted">
                            {index + 1}.
                          </span>
                          <div className="min-w-0 flex-1">
                            <p className="text-sm leading-snug whitespace-pre-wrap">
                              {q.question_text}
                            </p>
                            {q.question_bank_item_id ? (
                              <p className="mt-0.5 text-[11px] leading-snug text-muted">
                                {t('campaigns.questionTextReadonly')}
                              </p>
                            ) : null}
                          </div>
                        </div>
                        <ExpectedAnswerField
                          compact
                          className="mt-2 space-y-1"
                          value={q.expected_answer}
                          onChange={(value) =>
                            questions.updateExpectedAnswer(index, value)
                          }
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
                          <button
                            type="button"
                            onClick={() => questions.moveQuestion(index, -1)}
                            className="rounded border border-border px-2 py-0.5 text-xs"
                            disabled={index === 0}
                          >
                            {t('campaigns.wizardMoveUp')}
                          </button>
                          <button
                            type="button"
                            onClick={() => questions.moveQuestion(index, 1)}
                            className="rounded border border-border px-2 py-0.5 text-xs"
                            disabled={index === questions.selected.length - 1}
                          >
                            {t('campaigns.wizardMoveDown')}
                          </button>
                          <button
                            type="button"
                            onClick={() => questions.removeQuestion(index)}
                            className="rounded border border-border px-2 py-0.5 text-xs"
                          >
                            {t('campaigns.wizardRemove')}
                          </button>
                        </div>
                      </li>
                    ))}
                  </ol>
                )}
                <div className="flex flex-wrap gap-2 border-t border-border-subtle pt-3">
                  <button
                    type="button"
                    onClick={() => wizard.setStep('basics')}
                    className="btn btn-secondary"
                  >
                    {t('common.previous')}
                  </button>
                  <button
                    type="button"
                    disabled={wizard.saving}
                    onClick={() => void questions.saveQuestions()}
                    className="btn btn-primary"
                  >
                    {wizard.saving ? t('common.loading') : t('common.next')}
                  </button>
                </div>
              </section>
            </aside>
          </div>
        </div>
      )}

      {wizard.step === 'cvs' && wizard.campaignId && (
        <div className="space-y-6">
          <section className="rounded-lg border border-border bg-surface p-5 space-y-3">
            <h2 className="text-sm font-medium">{t('campaigns.bulkImport')}</h2>
            <p className="text-xs text-muted">{t('campaigns.bulkImportHint')}</p>
            <label
              className={`flex min-h-32 cursor-pointer flex-col items-center justify-center rounded-lg border-2 border-dashed border-border px-4 py-8 text-center text-sm text-muted hover:border-accent/40 ${cvImport.uploading ? 'opacity-50' : ''}`}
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
              <h2 className="border-b border-border bg-surface-raised px-4 py-3 text-sm font-medium">
                {t('campaigns.importStatus')}
              </h2>
              <table className="w-full min-w-[640px] table-fixed text-sm">
                <thead className="bg-surface-raised text-xs uppercase text-muted">
                  <tr>
                    <th className="w-[22%] px-4 py-2 text-left">File</th>
                    <th className="w-[40%] px-4 py-2 text-left">Profile</th>
                    <th className="w-[18%] px-4 py-2 text-left">Status</th>
                    <th className="w-[20%] px-4 py-2 text-left">Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {cvImport.importItems.map((item) => (
                    <tr key={item.id} className="border-t border-border-subtle align-top">
                      <td className="px-4 py-3 text-xs break-words">
                        {item.original_filename ?? '—'}
                      </td>
                      <td className="min-w-0 px-4 py-3">
                        {cvImport.editItem?.id === item.id ? (
                          <div className="space-y-1.5">
                            <input
                              className={inputClass}
                              value={cvImport.editEmail}
                              onChange={(e) => cvImport.setEditEmail(e.target.value)}
                              placeholder="Email"
                            />
                            <input
                              className={inputClass}
                              value={cvImport.editName}
                              onChange={(e) => cvImport.setEditName(e.target.value)}
                              placeholder="Full name"
                            />
                            <input
                              className={inputClass}
                              value={cvImport.editPhone}
                              onChange={(e) => cvImport.setEditPhone(e.target.value)}
                              placeholder="Phone"
                            />
                            <div className="flex gap-1.5 pt-0.5">
                              <button
                                type="button"
                                disabled={cvImport.savingItemId === item.id}
                                className="btn btn-primary btn-sm"
                                onClick={() => void cvImport.saveImportDraft(item)}
                              >
                                {cvImport.savingItemId === item.id
                                  ? t('common.loading')
                                  : t('common.save')}
                              </button>
                              <button
                                type="button"
                                className="btn btn-secondary btn-sm"
                                onClick={() => cvImport.cancelEdit()}
                              >
                                {t('common.cancel')}
                              </button>
                            </div>
                          </div>
                        ) : (
                          <div className="min-w-0 text-xs">
                            <div className="break-words">
                              {item.extracted_full_name ?? '—'}
                            </div>
                            <div className="break-all text-muted">
                              {item.extracted_email ?? '—'}
                            </div>
                            {item.extracted_skills?.length > 0 && (
                              <div className="mt-1 break-words text-muted">
                                {item.extracted_skills.slice(0, 5).join(', ')}
                              </div>
                            )}
                            <CvProfilePreview
                              preview={item.structured_preview}
                              href={
                                wizard.campaignId
                                  ? `/campaigns/${wizard.campaignId}/imports/${item.id}`
                                  : '#'
                              }
                            />
                          </div>
                        )}
                      </td>
                      <td className="px-4 py-3">
                        <ImportStatusBadge
                          status={item.status}
                          label={cvImport.importStatusLabel(item.status)}
                        />
                      </td>
                      <td className="px-4 py-3">
                        <div className="flex items-center gap-1">
                          {['ready', 'needs_review', 'duplicate'].includes(item.status) && (
                            <button
                              type="button"
                              className="btn btn-primary btn-sm"
                              onClick={() => void cvImport.confirmImportItem(item)}
                            >
                              {t('campaigns.importConfirm')}
                            </button>
                          )}
                          {item.status !== 'confirmed' && (
                            <RowActionsMenu
                              ariaLabel={t('common.moreActions')}
                              actions={[
                                ...(['ready', 'needs_review', 'duplicate'].includes(
                                  item.status,
                                )
                                  ? [
                                      {
                                        label: t('campaigns.importEdit'),
                                        onSelect: () => cvImport.startEdit(item),
                                      },
                                    ]
                                  : []),
                                {
                                  label:
                                    cvImport.deletingItemId === item.id
                                      ? t('common.deleting')
                                      : t('common.delete'),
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

          <button
            type="button"
            onClick={() => router.push(`/campaigns/${wizard.campaignId}`)}
            className="btn btn-primary"
          >
            {t('campaigns.wizardFinish')}
          </button>
        </div>
      )}
    </div>
  );
}
