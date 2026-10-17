'use client';

import { useState } from 'react';
import { useI18n } from '@/lib/i18n';
import type { MailLibrary } from '@/features/mail/types';
import { MailPreview } from '@/components/mail-preview';

export interface DesignChoice {
  html: string;
  designVersionId?: string;
  organizationDesignId?: string;
  systemTemplateId?: string;
  name: string;
}

interface CustomTemplateDesignPickerProps {
  library: MailLibrary;
  currentHtml: string;
  currentName?: string;
  onSelect: (choice: DesignChoice) => void;
}

/**
 * Design picker for a reusable mail template.
 * HR can choose a design from system designs, organization designs,
 * or system templates without altering the content snapshot.
 */
export function CustomTemplateDesignPicker({
  library,
  currentHtml,
  currentName,
  onSelect,
}: CustomTemplateDesignPickerProps) {
  const { t, locale } = useI18n();
  const [selected, setSelected] = useState<DesignChoice>(() => ({
    html: currentHtml,
    name: currentName ?? t('mail.wizard.noDesign'),
  }));

  function selectDesign(choice: DesignChoice) {
    setSelected(choice);
    onSelect(choice);
  }

  const items: DesignChoice[] = [
    ...library.system_templates.map((item) => ({
      name: item.name,
      html: item.design_html,
      systemTemplateId: item.id,
    })),
    ...library.system_designs.map((item) => ({
      name: item.design_name,
      html: item.html,
      designVersionId: item.id,
    })),
    ...library.organization_designs.map((item) => ({
      name: item.name,
      html: item.html,
      organizationDesignId: item.id,
    })),
  ];

  return (
    <div className="space-y-5">
      <div className="grid max-h-60 grid-cols-1 gap-2 overflow-y-auto rounded-lg border border-border bg-surface p-2">
        {items.map((item, idx) => {
          const isSelected = selected.name === item.name && selected.html === item.html;
          return (
            <button
              key={`${item.name}-${item.systemTemplateId ?? item.designVersionId ?? item.organizationDesignId ?? idx}`}
              type="button"
              onClick={() => selectDesign(item)}
              className={`flex items-center rounded-md px-3 py-2 text-left text-[13px] transition ${
                isSelected
                  ? 'bg-accent/10 text-foreground ring-1 ring-accent'
                  : 'text-muted hover:bg-surface-raised hover:text-foreground'
              }`}
            >
              <span className="truncate">{item.name}</span>
            </button>
          );
        })}
        {items.length === 0 && (
          <p className="px-2 py-4 text-center text-[13px] text-muted">
            {t('mail.customTemplates.noDesigns')}
          </p>
        )}
      </div>

      <div className="space-y-2">
        <p className="text-[13px] font-medium text-foreground">{t('mail.customTemplates.preview')}</p>
        <MailPreview
          subject={t('mail.wizard.previewContent')}
          body={t('mail.wizard.previewContent')}
          designHtml={selected.html}
          language={locale === 'en' ? 'en' : 'vi'}
        />
      </div>
    </div>
  );
}
