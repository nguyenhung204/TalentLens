'use client';

import { ArrowRight } from '@phosphor-icons/react';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { MailPreviewFrame } from '@/components/mail-preview';
import type { DesignChoice } from './types';
import type { MailWizard } from './use-mail-wizard';

/** Step 2: final preview (desktop / mobile) of the chosen design + content. */
export function PreviewStep({
  w,
  choice,
}: {
  w: MailWizard;
  choice: DesignChoice;
}) {
  const { t, mobile, subject, body, language } = w;
  return (
    <Card className="space-y-4">
      <div className="flex items-center justify-between">
        <h2 className="text-[18px] font-semibold">{t('mail.wizard.preview')}</h2>
        <Button size="xs" variant="secondary" onClick={() => w.setMobile((v) => !v)}>
          {mobile ? t('mail.wizard.desktop') : t('mail.wizard.mobile')}
        </Button>
      </div>
      <p className="text-[13px] text-muted">{w.selectedName}</p>
      {subject && (
        <div className="rounded-lg border border-border bg-surface-raised px-4 py-2.5">
          <span className="text-[11px] font-semibold uppercase tracking-wider text-muted">{t('mail.wizard.subject')}</span>
          <p className="mt-0.5 text-[14px] text-foreground">{subject}</p>
        </div>
      )}
      <div className="flex justify-center">
        <MailPreviewFrame
          title={t('mail.wizard.preview')}
          className={`h-[38rem] rounded-xl border bg-white shadow-sm transition-all ${
            mobile ? 'w-[375px] max-w-full' : 'w-full max-w-[760px]'
          }`}
          designHtml={choice.html}
          subject={subject}
          body={body}
          language={language}
        />
      </div>
      <div className="flex justify-between">
        <Button variant="ghost" onClick={() => w.setStep(1)}>
          {t('mail.wizard.back')}
        </Button>
        <Button onClick={() => w.setStep(3)}>
          {t('mail.wizard.continue')} <ArrowRight size={16} />
        </Button>
      </div>
    </Card>
  );
}
