'use client';

import { ArrowRight } from '@phosphor-icons/react';
import { Button } from '@/components/ui/button';
import { MailPreviewFrame } from '@/components/mail-preview';
import type { MailWizard } from './use-mail-wizard';

/** Full-screen preview of a freshly generated AI design. */
export function DesignPreviewModal({
  w,
  html,
}: {
  w: MailWizard;
  html: string;
}) {
  const { t } = w;
  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4 backdrop-blur-sm"
      onClick={() => w.setPreviewDesignHtml(null)}
    >
      <div
        className="relative flex flex-col rounded-2xl bg-surface shadow-2xl"
        style={{ width: '80vw', height: '80vh' }}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between border-b border-border px-5 py-3">
          <p className="text-[14px] font-semibold text-foreground">{t('mail.wizard.designPreviewTitle')}</p>
          <div className="flex items-center gap-2">
            <Button size="sm" onClick={w.continueWithPreviewedDesign}>
              {t('mail.wizard.useThisDesign')} <ArrowRight size={15} />
            </Button>
            <button
              type="button"
              onClick={() => w.setPreviewDesignHtml(null)}
              className="rounded p-1 text-[20px] leading-none text-muted hover:text-foreground"
              aria-label="Close"
            >
              ×
            </button>
          </div>
        </div>
        <MailPreviewFrame
          title={t('mail.wizard.designPreviewTitle')}
          className="min-h-0 flex-1 rounded-b-2xl"
          designHtml={html}
          language={w.language}
        />
      </div>
    </div>
  );
}
