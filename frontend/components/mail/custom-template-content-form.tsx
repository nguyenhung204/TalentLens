'use client';

import { useEffect, useState } from 'react';
import { useI18n } from '@/lib/i18n';
import { MailBodyEditor } from '@/components/mail-body-editor';

export interface CustomTemplateContent {
  subject: string;
  body: string;
  language: 'en' | 'vi';
}

interface CustomTemplateContentFormProps {
  value: CustomTemplateContent;
  onChange: (value: CustomTemplateContent) => void;
}

/**
 * Content editor for a reusable mail template.
 * Separates subject, body, and language so HR can update any one
 * without touching design.
 */
export function CustomTemplateContentForm({
  value,
  onChange,
}: CustomTemplateContentFormProps) {
  const { t, locale } = useI18n();
  const [subject, setSubject] = useState(value.subject);
  const [body, setBody] = useState(value.body);
  const [language, setLanguage] = useState<'en' | 'vi'>(value.language);

  useEffect(() => {
    setSubject(value.subject);
    setBody(value.body);
    setLanguage(value.language);
  }, [value.subject, value.body, value.language]);

  function emitChange(next: Partial<CustomTemplateContent>) {
    onChange({ subject, body, language, ...next });
  }

  return (
    <div className="space-y-5">
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-[1fr_auto]">
        <div>
          <label htmlFor="template-subject" className="block text-[13px] font-medium text-foreground">
            {t('mail.wizard.subject')}
          </label>
          <input
            id="template-subject"
            type="text"
            value={subject}
            onChange={(e) => {
              setSubject(e.target.value);
              emitChange({ subject: e.target.value });
            }}
            className="field-control mt-1.5 w-full"
            placeholder={t('mail.wizard.subject')}
          />
        </div>
        <div>
          <label htmlFor="template-language" className="block text-[13px] font-medium text-foreground">
            {t('mail.wizard.language')}
          </label>
          <select
            id="template-language"
            value={language}
            onChange={(e) => {
              const next = e.target.value as 'en' | 'vi';
              setLanguage(next);
              emitChange({ language: next });
            }}
            className="field-control mt-1.5 w-full min-w-[8rem]"
          >
            <option value="en">{t('mail.wizard.languageEn')}</option>
            <option value="vi">{t('mail.wizard.languageVi')}</option>
          </select>
        </div>
      </div>

      <div>
        <label className="block text-[13px] font-medium text-foreground">
          {t('mail.wizard.body')}
        </label>
        <div className="mt-1.5 rounded-lg border border-border bg-surface">
          <MailBodyEditor
            value={body}
            onChange={(plain) => {
              setBody(plain);
              emitChange({ body: plain });
            }}
            minHeight="12rem"
          />
        </div>
      </div>
    </div>
  );
}
