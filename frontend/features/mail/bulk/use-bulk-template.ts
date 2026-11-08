'use client';

import { useState } from 'react';
import type { MailLibrary } from '@/features/mail/types';
import { defaultBulkTemplate } from './default-template';
import type { BulkTemplateState } from './template-step';

function initial(): BulkTemplateState {
  return { templateId: 'default', language: 'vi', designHtml: null, ...defaultBulkTemplate('vi') };
}

/**
 * Template step state. Only the built-in default follows the language switch;
 * a saved template keeps its own content (picking it also sets its language).
 */
export function useBulkTemplate(library: MailLibrary | undefined) {
  const [value, setValue] = useState<BulkTemplateState>(initial);

  function selectTemplate(templateId: string) {
    if (templateId === 'default') {
      setValue((prev) => ({ ...prev, templateId, designHtml: null, ...defaultBulkTemplate(prev.language) }));
      return;
    }
    const custom = library?.custom_templates.find((tpl) => tpl.id === templateId);
    const system = library?.system_templates.find((tpl) => tpl.id === templateId);
    const picked = custom
      ? { snapshot: custom.content_snapshot, designHtml: custom.design_html_snapshot }
      : system
        ? { snapshot: system.content_snapshot, designHtml: system.design_html }
        : null;
    if (!picked) {
      setValue((prev) => ({ ...prev, templateId }));
      return;
    }
    setValue({
      templateId,
      subject: picked.snapshot.subject,
      body: picked.snapshot.body,
      language: picked.snapshot.language,
      designHtml: picked.designHtml,
    });
  }

  function setLanguage(language: 'vi' | 'en') {
    setValue((prev) =>
      prev.templateId === 'default' ? { ...prev, language, ...defaultBulkTemplate(language) } : { ...prev, language },
    );
  }

  function patch(next: Partial<BulkTemplateState>) {
    setValue((prev) => ({ ...prev, ...next }));
  }

  return { value, selectTemplate, setLanguage, patch };
}
