'use client';

import { useEffect, useState } from 'react';
import { useI18n } from '@/lib/i18n';
import type { MailCustomTemplate, MailLibrary } from '@/features/mail/types';
import {
  useMailLibraryQuery,
  useUpdateCustomMailTemplateMutation,
} from '@/features/mail/queries';
import { useOrgStore } from '@/stores/org-store';
import { Button } from '@/components/ui/button';
import { showToast } from '@/components/toast-stack';
import { RightDrawer, RightDrawerContent } from '@/components/ui/right-drawer';
import { MailPreview } from '@/components/mail-preview';
import { CustomTemplateContentForm } from './custom-template-content-form';
import { CustomTemplateDesignPicker, type DesignChoice } from './custom-template-design-picker';

type DrawerMode = 'content' | 'design' | 'language' | 'rename';

interface CustomTemplateDrawerProps {
  template: MailCustomTemplate | null;
  mode: DrawerMode | null;
  onClose: () => void;
}

/**
 * Right-side drawer for editing an existing reusable mail template.
 * Supports independent content, design, language, and rename operations.
 */
export function CustomTemplateDrawer({
  template,
  mode,
  onClose,
}: CustomTemplateDrawerProps) {
  const { t } = useI18n();
  const { currentOrgId } = useOrgStore();
  const libraryQuery = useMailLibraryQuery(currentOrgId);
  const updateTemplate = useUpdateCustomMailTemplateMutation(currentOrgId);

  const [name, setName] = useState(template?.name ?? '');
  const [subject, setSubject] = useState(template?.content_snapshot.subject ?? '');
  const [body, setBody] = useState(template?.content_snapshot.body ?? '');
  const [language, setLanguage] = useState<'en' | 'vi'>(
    template?.content_snapshot.language ?? 'en',
  );
  const [designChoice, setDesignChoice] = useState<DesignChoice>({
    html: template?.design_html_snapshot ?? '',
    name: template?.name ?? '',
  });

  useEffect(() => {
    if (!template) return;
    setName(template.name);
    setSubject(template.content_snapshot.subject);
    setBody(template.content_snapshot.body);
    setLanguage(template.content_snapshot.language);
    setDesignChoice({
      html: template.design_html_snapshot,
      name: template.name,
    });
  }, [template]);

  function handleClose() {
    onClose();
  }

  async function handleSave() {
    if (!template) return;
    try {
      if (mode === 'content' || mode === 'language') {
        await updateTemplate.mutateAsync({
          id: template.id,
          input: {
            content: { subject, body, language },
          },
        });
      } else if (mode === 'design') {
        await updateTemplate.mutateAsync({
          id: template.id,
          input: {
            design_html: designChoice.html,
          },
        });
      } else if (mode === 'rename') {
        await updateTemplate.mutateAsync({
          id: template.id,
          input: { name: name.trim() || template.name },
        });
      }
      showToast(t('mail.customTemplates.saveSuccess'), 'success');
      // Close drawer and redirect to templates list with clear next action
      handleClose();
    } catch (error) {
      showToast(
        error instanceof Error ? error.message : t('mail.customTemplates.saveError'),
        'error',
      );
    }
  }

  const isOpen = Boolean(template) && mode !== null;
  const titleKey = {
    content: 'mail.customTemplates.editContent',
    design: 'mail.customTemplates.changeDesign',
    language: 'mail.customTemplates.changeLanguage',
    rename: 'mail.customTemplates.rename',
  }[mode ?? 'content'];

  const previewHtml = designChoice.html || template?.design_html_snapshot;

  return (
    <RightDrawer open={isOpen} onOpenChange={(open) => { if (!open) handleClose(); }}>
      <RightDrawerContent title={t(titleKey as 'mail.customTemplates.editContent')}>
        <div className="space-y-5">
          {mode === 'rename' && (
            <div>
              <label className="block text-[13px] font-medium text-foreground">
                {t('mail.wizard.templateName')}
              </label>
              <input
                type="text"
                value={name}
                onChange={(e) => setName(e.target.value)}
                className="field-control mt-1.5 w-full"
              />
            </div>
          )}

          {(mode === 'content' || mode === 'language') && (
            <CustomTemplateContentForm
              value={{ subject, body, language }}
              onChange={(next) => {
                setSubject(next.subject);
                setBody(next.body);
                setLanguage(next.language);
              }}
            />
          )}

          {mode === 'design' && libraryQuery.data && (
            <CustomTemplateDesignPicker
              library={libraryQuery.data}
              currentHtml={template?.design_html_snapshot ?? ''}
              currentName={template?.name}
              onSelect={setDesignChoice}
            />
          )}

          {mode !== 'design' && (
            <div className="space-y-2">
              <p className="text-[13px] font-medium text-foreground">{t('mail.customTemplates.preview')}</p>
              <MailPreview
                subject={subject}
                body={body}
                designHtml={previewHtml}
                language={language}
              />
            </div>
          )}

          <div className="flex justify-end gap-2 pt-4">
            <Button variant="secondary" onClick={handleClose}>
              {t('common.cancel')}
            </Button>
            <Button
              onClick={() => void handleSave()}
              disabled={updateTemplate.isPending}
              loading={updateTemplate.isPending}
            >
              {t('common.save')}
            </Button>
          </div>
        </div>
      </RightDrawerContent>
    </RightDrawer>
  );
}
