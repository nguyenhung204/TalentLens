'use client';

import { Check } from '@phosphor-icons/react';
import { MailPreviewFrame } from '@/components/mail-preview';
import type { MailAiQuota } from '@/features/mail/api';
import { useI18n } from '@/lib/i18n';
import type { DesignChoice, WizardLanguage } from './types';

// Design card: renders the full email scaled down to fit the card.
const CARD_PREVIEW_H = 360;

export interface DesignCardProps {
  name: string;
  html: string;
  content?: { subject: string; body: string; language?: 'vi' | 'en' };
  selected?: boolean;
  next?: DesignChoice;
  language: WizardLanguage;
  onChoose: (
    next: DesignChoice,
    content?: { subject: string; body: string },
  ) => void;
}

/** One selectable design/template card with a live preview frame. */
export function DesignCard({
  name,
  html,
  content,
  selected = false,
  next,
  language,
  onChoose,
}: DesignCardProps) {
  return (
    <button
      type="button"
      onClick={() => onChoose(next ?? { html }, content)}
      className={`overflow-hidden rounded-xl border text-left transition ${
        selected ? 'border-accent ring-1 ring-accent' : 'border-border hover:border-accent'
      }`}
    >
      {/* Clip container: fixed preview height, hides anything outside. */}
      <div
        className="w-full overflow-hidden bg-white"
        style={{ height: `${CARD_PREVIEW_H}px` }}
      >
        <MailPreviewFrame
          title={`${name} preview`}
          scrolling="no"
          className="pointer-events-none block w-full border-0"
          style={{ height: `${CARD_PREVIEW_H}px` }}
          designHtml={html}
          subject={content?.subject}
          body={content?.body}
          language={content?.language ?? language}
        />
      </div>
      <div className="px-4 py-3">
        <p className="text-[13px] font-medium leading-snug">{name}</p>
      </div>
    </button>
  );
}

/** "n/max remaining" pill for the AI quota; warning colour when exhausted. */
export function QuotaBadge({
  quota,
  baseClass,
}: {
  quota: MailAiQuota['content'];
  baseClass: string;
}) {
  const { t } = useI18n();
  return (
    <span
      className={`${baseClass} text-[11px] font-medium ${
        quota.remaining > 0
          ? 'bg-accent/10 text-accent border border-accent/20'
          : 'bg-warning/15 text-warning border border-warning/30'
      }`}
    >
      {t('mail.wizard.aiQuotaRemaining', {
        remaining: quota.remaining,
        max: quota.limit,
      })}
    </span>
  );
}

/** Numbered step rail on top of the wizard. */
export function WizardStepRail({
  steps,
  step,
}: {
  steps: string[];
  step: number;
}) {
  return (
    <ol className="grid grid-cols-2 gap-2 sm:grid-cols-4">
      {steps.map((label, index) => (
        <li
          key={label}
          className={`rounded-lg border px-3 py-2 text-[12px] ${
            index === step
              ? 'border-accent bg-accent-subtle text-foreground'
              : 'border-border text-muted'
          }`}
        >
          <span className="mr-1">
            {index < step ? <Check className="inline" size={13} /> : index + 1}
          </span>
          {label}
        </li>
      ))}
    </ol>
  );
}
