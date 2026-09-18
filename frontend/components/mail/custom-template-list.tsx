'use client';

import type { ColumnDef } from '@tanstack/react-table';
import type { MailCustomTemplate } from '@/features/mail/types';
import { DataTable } from '@/components/data-table';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { RowActionsMenu } from '@/components/row-actions-menu';
import { useI18n } from '@/lib/i18n';

type TemplateMode = 'content' | 'design' | 'language' | 'rename';

interface CustomTemplateListProps {
  templates: MailCustomTemplate[];
  onEdit: (template: MailCustomTemplate, mode: TemplateMode) => void;
  onDuplicate: (template: MailCustomTemplate) => void;
  onPreview: (template: MailCustomTemplate) => void;
}

/**
 * List of reusable custom mail templates with action menus and preview.
 */
export function CustomTemplateList({
  templates,
  onEdit,
  onDuplicate,
  onPreview,
}: CustomTemplateListProps) {
  const { t, locale } = useI18n();

  const columns: ColumnDef<MailCustomTemplate, unknown>[] = [
    {
      accessorKey: 'name',
      header: t('mail.customTemplates.colName'),
      cell: ({ row }) => (
        <span className="font-medium text-foreground">{row.original.name}</span>
      ),
    },
    {
      accessorKey: 'content_snapshot.subject',
      header: t('mail.templates.subject'),
      cell: ({ row }) => (
        <span className="text-[13px] text-muted">
          {row.original.content_snapshot.subject}
        </span>
      ),
    },
    {
      accessorKey: 'language',
      header: t('mail.customTemplates.colLanguage'),
      cell: ({ row }) => (
        <Badge variant="neutral" className="uppercase">
          {row.original.language}
        </Badge>
      ),
    },
    {
      accessorKey: 'updated_at',
      header: t('mail.templates.attachedAt'),
      cell: ({ row }) => (
        <span className="text-[13px] text-muted">
          {new Date(row.original.updated_at).toLocaleString(locale)}
        </span>
      ),
    },
    {
      id: 'actions',
      header: () => <span className="sr-only">{t('common.actions')}</span>,
      enableSorting: false,
      cell: ({ row }) => (
        <div className="flex justify-end gap-2">
          <Button
            size="xs"
            variant="ghost"
            onClick={() => onPreview(row.original)}
          >
            {t('mail.delivery.preview')}
          </Button>
          <RowActionsMenu
            ariaLabel={t('common.moreActions')}
            actions={[
              {
                label: t('mail.customTemplateActions.editContent'),
                onSelect: () => onEdit(row.original, 'content'),
              },
              {
                label: t('mail.customTemplateActions.changeDesign'),
                onSelect: () => onEdit(row.original, 'design'),
              },
              {
                label: t('mail.customTemplateActions.changeLanguage'),
                onSelect: () => onEdit(row.original, 'language'),
              },
              {
                label: t('mail.customTemplateActions.rename'),
                onSelect: () => onEdit(row.original, 'rename'),
              },
              {
                label: t('mail.customTemplateActions.duplicate'),
                onSelect: () => onDuplicate(row.original),
              },
            ]}
          />
        </div>
      ),
    },
  ];

  return (
    <div className="space-y-3">
      <h3 className="text-[15px] font-semibold text-foreground">
        {t('mail.customTemplates.title')}
      </h3>
      {templates.length === 0 ? (
        <p className="py-6 text-center text-[13px] text-muted">
          {t('mail.customTemplates.emptyDescription')}
        </p>
      ) : (
        <DataTable
          columns={columns}
          data={templates}
          searchPlaceholder={t('mail.customTemplates.search')}
          emptyMessage={t('mail.customTemplates.emptySearch')}
        />
      )}
    </div>
  );
}
