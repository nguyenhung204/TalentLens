'use client';

import { ArrowLeft, ArrowRight } from '@phosphor-icons/react';
import { Button } from '@/components/ui/button';
import { MailBodyEditor } from '@/components/mail-body-editor';
import { useI18n } from '@/lib/i18n';
import type { MailLibrary } from '@/features/mail/types';

export interface BulkTemplateState {
  templateId: string;
  subject: string;
  body: string;
  language: 'vi' | 'en';
  designHtml: string | null;
}

interface TemplateStepProps {
  value: BulkTemplateState;
  library: MailLibrary | undefined;
  onTemplate: (templateId: string) => void;
  onLanguage: (language: 'vi' | 'en') => void;
  onChange: (patch: Partial<BulkTemplateState>) => void;
  onBack: () => void;
  onNext: () => void;
}

const LANGUAGES: ReadonlyArray<{ value: 'vi' | 'en'; label: string }> = [
  { value: 'vi', label: 'Tiếng Việt (VI)' },
  { value: 'en', label: 'English (EN)' },
];

/** Step 2 of the bulk drawer: template, language, subject and body. */
export function BulkTemplateStep({ value, library, onTemplate, onLanguage, onChange, onBack, onNext }: TemplateStepProps) {
  const { t } = useI18n();
  return (
    <div className="space-y-4">
      <div>
        <label className="mb-1 block text-[13px] font-medium text-foreground">{t('mailBulk.templateLabel')}</label>
        <select
          className="field-control w-full text-[13px]"
          value={value.templateId}
          onChange={(e) => onTemplate(e.target.value)}
        >
          <option value="default">{t('mailBulk.templateDefault')}</option>
          {library?.custom_templates.map((tpl) => (
            <option key={tpl.id} value={tpl.id}>
              {t('mailBulk.templateCustom', { name: tpl.name, lang: tpl.language.toUpperCase() })}
            </option>
          ))}
          {library?.system_templates.map((tpl) => (
            <option key={tpl.id} value={tpl.id}>
              {t('mailBulk.templateSystem', { name: tpl.name, lang: tpl.language.toUpperCase() })}
            </option>
          ))}
        </select>
      </div>

      <div className="flex items-center gap-4">
        <span className="text-[13px] font-medium text-foreground">{t('mailBulk.languageLabel')}</span>
        <div className="flex gap-2">
          {LANGUAGES.map((lang) => (
            <button
              key={lang.value}
              type="button"
              onClick={() => onLanguage(lang.value)}
              className={`rounded-md border px-3 py-1 text-[12px] font-medium ${
                value.language === lang.value
                  ? 'border-accent bg-accent text-accent-foreground'
                  : 'border-border text-muted hover:text-foreground'
              }`}
            >
              {lang.label}
            </button>
          ))}
        </div>
      </div>

      <div>
        <label className="mb-1 block text-[13px] font-medium text-foreground">{t('mailBulk.subjectLabel')}</label>
        <input
          type="text"
          value={value.subject}
          onChange={(e) => onChange({ subject: e.target.value })}
          className="field-control w-full text-[13px]"
          placeholder={t('mailBulk.subjectPlaceholder')}
        />
      </div>

      <div>
        <label className="mb-1.5 block text-[13px] font-medium text-foreground">{t('mailBulk.bodyLabel')}</label>
        <MailBodyEditor
          value={value.body}
          onChange={(body) => onChange({ body })}
          minHeight="14rem"
          designHasCtaButton={Boolean(value.designHtml?.includes('{{interview_url}}'))}
        />
      </div>

      <div className="flex items-center justify-between border-t border-border pt-4">
        <Button variant="secondary" onClick={onBack}>
          <ArrowLeft size={14} className="mr-1.5" /> {t('mailBulk.back')}
        </Button>
        <Button disabled={!value.subject.trim() || !value.body.trim()} onClick={onNext}>
          {t('mailBulk.previewInvite')} <ArrowRight size={14} className="ml-1.5" />
        </Button>
      </div>
    </div>
  );
}
