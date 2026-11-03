'use client';

import { useI18n } from '@/lib/i18n';
import { Button } from '@/components/ui/button';
import { MarkdownEditor } from '@/components/markdown-editor';
import type { useCampaignWizard } from '@/hooks/use-campaign-wizard';
import { StickyFooterBar } from './wizard-footer';

export function BasicsStep({ wizard }: { wizard: ReturnType<typeof useCampaignWizard> }) {
  const { t } = useI18n();
  return (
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
  );
}
