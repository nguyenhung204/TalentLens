'use client';

import { useEffect, useState } from 'react';
import { useI18n } from '@/lib/i18n';
import { MarkdownPreview } from '@/components/markdown-preview';
import { MarkdownEditor } from '@/components/markdown-editor';

interface ExpectedAnswerFieldProps {
  value: string;
  onChange?: (value: string) => void;
  /** Field label (e.g. campaign answer vs sample). */
  label: string;
  hint?: string;
  placeholder?: string;
  ariaLabel?: string;
  /** Read-only markdown preview (recommend cards). */
  readOnly?: boolean;
  /** Prefer compact spacing in sticky wizard sidebar. */
  compact?: boolean;
  /** Start in edit mode even when value is non-empty. */
  defaultEditing?: boolean;
  className?: string;
  previewClassName?: string;
  textareaClassName?: string;
}

export function ExpectedAnswerField({
  value,
  onChange,
  label,
  hint,
  placeholder,
  ariaLabel,
  readOnly = false,
  compact = false,
  defaultEditing = false,
  className,
  previewClassName,
  textareaClassName,
}: ExpectedAnswerFieldProps) {
  const { t } = useI18n();
  const hasContent = Boolean(value.trim());
  const [editing, setEditing] = useState(
    () => !readOnly && (defaultEditing || !hasContent),
  );

  // When value becomes empty while in preview, switch to edit so HR can type.
  useEffect(() => {
    if (readOnly) return;
    if (!value.trim()) setEditing(true);
  }, [value, readOnly]);

  const showEditToggle = !readOnly && hasContent && onChange;

  return (
    <div className={className ?? 'space-y-1'}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <label className="block text-xs font-medium text-muted">{label}</label>
        {showEditToggle ? (
          <button
            type="button"
            className="text-xs font-medium text-accent hover:underline"
            onClick={() => setEditing((prev) => !prev)}
          >
            {editing
              ? t('campaigns.expectedAnswerPreview')
              : t('campaigns.expectedAnswerEdit')}
          </button>
        ) : null}
      </div>

      {readOnly || !editing || !onChange ? (
        <div
          className={
            previewClassName ??
            `rounded-md border border-border-subtle bg-surface-raised/40 ${
              compact ? 'max-h-36 overflow-y-auto px-2.5 py-2' : 'max-h-56 overflow-y-auto px-3 py-2.5'
            }`
          }
        >
          {hasContent ? (
            <MarkdownPreview
              content={value}
              className={compact ? 'text-xs [&_p]:my-1 [&_h1]:text-base [&_h2]:text-sm [&_h3]:text-sm [&_li]:text-xs' : ''}
            />
          ) : (
            <p className="text-xs italic text-muted">
              {t('campaigns.expectedAnswerEmpty')}
            </p>
          )}
        </div>
      ) : (
        <MarkdownEditor
          value={value}
          onChange={(md) => onChange?.(md)}
          placeholder={placeholder}
          minHeight={compact ? '4.5rem' : '5.5rem'}
          className={textareaClassName ?? ''}
        />
      )}

      {hint ? (
        <p className="text-[11px] leading-snug text-muted">{hint}</p>
      ) : null}
    </div>
  );
}
