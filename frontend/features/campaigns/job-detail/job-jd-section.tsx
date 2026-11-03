'use client';

import { Code, Eye, PencilSimple } from '@phosphor-icons/react';
import { useI18n } from '@/lib/i18n';
import { Button } from '@/components/ui/button';
import { MarkdownEditor } from '@/components/markdown-editor';
import { MarkdownPreview } from '@/components/markdown-preview';
import type { JobDescription } from '@/features/campaigns/types';
import type { JobDetailState } from './use-job-detail';

export function JobJdSection({
  jd,
  isEditable,
  editor,
}: {
  jd: JobDescription;
  isEditable: boolean;
  editor: JobDetailState['jdEditor'];
}) {
  const { t } = useI18n();
  const {
    showJdEditor,
    setShowJdEditor,
    editJdText,
    setEditJdText,
    savingJd,
    jdViewMode,
    setJdViewMode,
    handleSaveJd,
  } = editor;

  return (
    <section className="border-t border-border py-6">
      <div className="mb-5 flex items-baseline justify-between gap-4">
        <div>
          <h2 className="text-[11px] font-medium uppercase tracking-widest text-muted">
            {t('campaigns.wizardJd')}
          </h2>
        </div>
        <div className="flex items-center gap-2">
          {!showJdEditor && (
            <div className="inline-flex items-center rounded-lg border border-border bg-surface-raised p-0.5 text-xs">
              <button
                type="button"
                onClick={() => setJdViewMode('markdown')}
                className={`inline-flex items-center gap-1.5 rounded-md px-2.5 py-1 text-[12px] font-medium transition-colors ${
                  jdViewMode === 'markdown'
                    ? 'bg-surface text-foreground shadow-xs font-semibold'
                    : 'text-muted hover:text-foreground'
                }`}
              >
                <Eye className="h-3.5 w-3.5 text-accent" />
                {t('campaigns.jdPreview')}
              </button>
              <button
                type="button"
                onClick={() => setJdViewMode('raw')}
                className={`inline-flex items-center gap-1.5 rounded-md px-2.5 py-1 text-[12px] font-medium transition-colors ${
                  jdViewMode === 'raw'
                    ? 'bg-surface text-foreground shadow-xs font-semibold'
                    : 'text-muted hover:text-foreground'
                }`}
              >
                <Code className="h-3.5 w-3.5" />
                {t('campaigns.jdRaw')}
              </button>
            </div>
          )}
          {isEditable && !showJdEditor && (
            <Button
              variant="secondary"
              size="sm"
              onClick={() => {
                setEditJdText(jd.description_text);
                setShowJdEditor(true);
              }}
            >
              <PencilSimple className="mr-1.5 h-3.5 w-3.5" />
              {t('common.edit')}
            </Button>
          )}
        </div>
      </div>

      {showJdEditor ? (
        <div className="space-y-4">
          <MarkdownEditor
            value={editJdText}
            onChange={setEditJdText}
            placeholder={t('campaigns.wizardJdHint')}
            minHeight="21rem"
          />

          <div className="flex gap-2">
            <Button onClick={handleSaveJd} disabled={savingJd || !editJdText.trim()}>
              {savingJd ? t('common.saving') : t('common.save')}
            </Button>
            <Button
              variant="secondary"
              onClick={() => {
                setShowJdEditor(false);
                setEditJdText(jd.description_text);
              }}
            >
              {t('common.cancel')}
            </Button>
          </div>
        </div>
      ) : (
        <div className="rounded-md border border-border-subtle bg-surface p-5">
          {jdViewMode === 'markdown' ? (
            <MarkdownPreview
              content={jd.description_text}
              emptyFallback={t('campaigns.jdEmpty')}
            />
          ) : (
            <pre className="whitespace-pre-wrap font-mono text-[13px] leading-relaxed text-foreground/80">
              {jd.description_text}
            </pre>
          )}
        </div>
      )}
    </section>
  );
}
