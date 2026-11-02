'use client';

import { Check } from '@phosphor-icons/react';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import type { MailWizard } from './use-mail-wizard';

/** Success banner after saving a reusable template, with the next actions. */
function SaveSuccessBanner({ w }: { w: MailWizard }) {
  const { t } = w;
  return (
    <div className="mb-4 flex items-start gap-3 rounded-xl bg-accent-subtle/50 p-4">
      <div className="mt-0.5">
        <Check className="h-5 w-5 text-accent" />
      </div>
      <div className="flex-1">
        <p className="text-[13px] font-semibold text-accent-foreground">
          {t('mail.wizard.templateSaved')}
        </p>
        <p className="mt-1 text-[13px] text-accent-muted">
          {t('mail.wizard.nextSteps')}
        </p>
        <div className="mt-3 flex gap-2">
          <Button size="xs" variant="secondary" onClick={w.resetAfterSave}>
            {t('mail.wizard.createAnother')}
          </Button>
          <Button size="xs" onClick={w.goToCampaignsAfterSave}>
            {t('mail.wizard.goToCampaigns')}
          </Button>
        </div>
      </div>
      <button
        type="button"
        onClick={() => w.setSaveSuccess(false)}
        className="mt-0.5 text-accent-muted hover:text-accent"
        aria-label="Close"
      >
        <svg className="h-4 w-4" viewBox="0 0 24 24" fill="none" stroke="currentColor">
          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
        </svg>
      </button>
    </div>
  );
}

/** Step 3: pick a campaign, optionally save as reusable template, attach. */
export function AttachStep({ w }: { w: MailWizard }) {
  const { t, busyAction, campaignId, saveTemplate, templateName } = w;
  return (
    <Card className="space-y-4">
      <div>
        <h2 className="text-[18px] font-semibold">{t('mail.wizard.saveOrAttach')}</h2>
        <p className="mt-1 text-[13px] text-muted">{t('mail.wizard.saveOrAttachHint')}</p>
      </div>

      <select
        className="field-control w-full"
        value={campaignId}
        onChange={(e) => w.setCampaignId(e.target.value)}
      >
        <option value="">{t('mail.wizard.selectCampaign')}</option>
        {w.campaigns.map((campaign) => (
          <option key={campaign.id} value={campaign.id}>
            {campaign.title}
          </option>
        ))}
      </select>

      <label className="flex items-center gap-2 text-[13px]">
        <input
          type="checkbox"
          checked={saveTemplate}
          onChange={(e) => w.setSaveTemplate(e.target.checked)}
        />
        {t('mail.wizard.saveTemplate')}
      </label>

      {saveTemplate && (
        <input
          className="field-control w-full"
          value={templateName}
          onChange={(e) => w.setTemplateName(e.target.value)}
          placeholder={t('mail.wizard.templateName')}
        />
      )}

      {/* Success banner after saving template - clear next action */}
      {w.saveSuccess && <SaveSuccessBanner w={w} />}

      <div className="flex justify-between">
        <Button variant="ghost" onClick={() => w.setStep(2)}>
          {t('mail.wizard.back')}
        </Button>
        <div className="flex gap-2">
          {saveTemplate && !campaignId && (
            <Button
              loading={busyAction === 'save-template'}
              disabled={busyAction !== null || !templateName.trim()}
              onClick={() => void w.saveReusableTemplate()}
            >
              {t('mail.wizard.saveTemplateOnly')}
            </Button>
          )}
          <Button
            loading={busyAction === 'attach'}
            disabled={busyAction !== null || !campaignId || (saveTemplate && !templateName.trim())}
            onClick={() => void w.attach()}
          >
            {t('mail.wizard.attachMail')}
          </Button>
        </div>
      </div>
    </Card>
  );
}
