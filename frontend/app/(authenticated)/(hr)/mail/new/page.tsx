'use client';

import Link from 'next/link';
import { ArrowLeft } from '@phosphor-icons/react';
import { Button } from '@/components/ui/button';
import { useMailWizard } from '@/features/mail/wizard/use-mail-wizard';
import { WizardStepRail } from '@/features/mail/wizard/wizard-parts';
import { DesignStep } from '@/features/mail/wizard/design-step';
import { ContentStep } from '@/features/mail/wizard/content-step';
import { PreviewStep } from '@/features/mail/wizard/preview-step';
import { AttachStep } from '@/features/mail/wizard/attach-step';
import { DesignPreviewModal } from '@/features/mail/wizard/design-preview-modal';

export default function NewMailPage() {
  const wizard = useMailWizard();
  const { t, step, choice, previewDesignHtml } = wizard;

  return (
    <div className="mx-auto max-w-5xl space-y-7">
      <header className="flex items-end justify-between gap-4">
        <h1 className="text-[24px] font-semibold text-foreground">{t('mail.wizard.title')}</h1>
        <Button asChild size="sm" variant="ghost">
          <Link href="/mail">
            <ArrowLeft size={16} /> {t('mail.wizard.backToHistory')}
          </Link>
        </Button>
      </header>

      <WizardStepRail steps={wizard.steps} step={step} />

      {step === 0 && <DesignStep w={wizard} />}
      {step === 1 && <ContentStep w={wizard} />}
      {step === 2 && choice && <PreviewStep w={wizard} choice={choice} />}
      {step === 3 && <AttachStep w={wizard} />}

      {previewDesignHtml && (
        <DesignPreviewModal w={wizard} html={previewDesignHtml} />
      )}
    </div>
  );
}
