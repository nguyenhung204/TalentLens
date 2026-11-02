'use client';

import { ArrowRight, MagicWand } from '@phosphor-icons/react';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { MailBodyEditor } from '@/components/mail-body-editor';
import { QuotaBadge } from './wizard-parts';
import type { WizardLanguage } from './types';
import type { MailWizard } from './use-mail-wizard';

const TONE_ACTIONS = [
  ['rewrite', 'mail.wizard.rewrite'],
  ['shorten', 'mail.wizard.shorten'],
  ['expand', 'mail.wizard.expand'],
  ['professional', 'mail.wizard.professional'],
  ['friendly', 'mail.wizard.friendly'],
  ['improve_cta', 'mail.wizard.improveCta'],
] as const;

/** Step 1: language, AI draft generation, subject/body editing, tone actions. */
export function ContentStep({ w }: { w: MailWizard }) {
  const { t, aiQuota, busyAction, body, choice } = w;
  const contentExhausted = aiQuota !== null && aiQuota.content.remaining <= 0;

  return (
    <Card className="space-y-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="text-[18px] font-semibold">{t('mail.wizard.createContent')}</h2>
          <p className="mt-1 text-[13px] text-muted">{t('mail.wizard.contentAiHint')}</p>
        </div>
        <label className="flex items-center gap-2 text-[13px] font-medium">
          {t('mail.wizard.language')}
          <select
            className="field-control"
            value={w.language}
            onChange={(e) => w.setLanguage(e.target.value as WizardLanguage)}
          >
            <option value="en">{t('mail.wizard.languageEn')}</option>
            <option value="vi">{t('mail.wizard.languageVi')}</option>
          </select>
        </label>
      </div>

      <div className="rounded-xl border border-border p-4">
        <div className="flex items-center justify-between">
          <label className="block text-[13px] font-medium">
            {t('mail.wizard.aiInstruction')}
          </label>
          {aiQuota && (
            <QuotaBadge quota={aiQuota.content} baseClass="rounded-full px-2 py-0.5" />
          )}
        </div>
        {aiQuota && aiQuota.content.remaining <= 0 && (
          <div className="mt-2 rounded-lg border border-warning/30 bg-warning/10 p-3 text-[12px] text-warning">
            {t('mail.wizard.aiContentLimitWarning', { limit: aiQuota.content.limit })}
          </div>
        )}
        <textarea
          className="field-control mt-2 min-h-24 resize-none overflow-hidden"
          value={w.instruction}
          onChange={(e) => w.setInstruction(e.target.value)}
          placeholder={t('mail.wizard.contentPrompt')}
          disabled={contentExhausted}
        />
        <Button
          className="mt-3"
          size="sm"
          variant="secondary"
          loading={busyAction === 'generate'}
          disabled={busyAction !== null || !w.instruction.trim() || contentExhausted}
          onClick={() => void w.applyAi('generate')}
        >
          <MagicWand size={15} /> {t('mail.wizard.generateDraft')}
        </Button>
        <p className="mt-2 text-[11px] text-muted">
          {t('mail.wizard.aiVariableNote')}
        </p>
      </div>

      <label className="block text-[13px] font-medium">
        {t('mail.wizard.subject')}
        <input
          className="field-control mt-1 w-full"
          value={w.subject}
          onChange={(e) => w.setSubject(e.target.value)}
        />
      </label>

      <label className="block text-[13px] font-medium">
        {t('mail.wizard.body')}
        <div className="mt-1">
          <MailBodyEditor
            value={body}
            onChange={w.setBody}
            disabled={busyAction !== null}
            minHeight="18rem"
            designHasCtaButton={Boolean(choice?.html?.includes('{{interview_url}}'))}
          />
        </div>
      </label>

      {/* One-click tone improvements — each tracks its own loading state */}
      {body.trim() && (
        <div className="rounded-xl border border-border p-4">
          <div className="flex items-center justify-between">
            <p className="text-[13px] font-medium">{t('mail.wizard.improveDraft')}</p>
            {aiQuota && (
              <QuotaBadge quota={aiQuota.content} baseClass="rounded-full px-2 py-0.5" />
            )}
          </div>
          <div className="mt-3 flex flex-wrap gap-2">
            {TONE_ACTIONS.map(([action, labelKey]) => (
              <Button
                key={action}
                size="xs"
                variant="secondary"
                // Only THIS button spins; others stay normal
                loading={busyAction === action}
                disabled={busyAction !== null || contentExhausted}
                onClick={() => void w.applyAi(action)}
              >
                {t(labelKey)}
              </Button>
            ))}
          </div>
        </div>
      )}

      <div className="flex justify-between">
        <Button variant="ghost" onClick={() => w.setStep(0)}>
          {t('mail.wizard.back')}
        </Button>
        <Button
          disabled={!w.subject.trim() || !body.trim()}
          onClick={() => w.setStep(2)}
        >
          {t('mail.wizard.continue')} <ArrowRight size={16} />
        </Button>
      </div>
    </Card>
  );
}
