'use client';

import { Dialog, DialogContent } from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { useI18n } from '@/lib/i18n';

export interface SettingChange {
  key: string;
  label: string;
  before: string;
  after: string;
}

/** Review-before-save: lists every pending change as "old → new". */
export function SettingsDiffDialog({
  open,
  onOpenChange,
  changes,
  saving,
  onConfirm,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  changes: SettingChange[];
  saving: boolean;
  onConfirm: () => void;
}) {
  const { t } = useI18n();
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        className="max-w-lg"
        title={t('admin.settings.reviewTitle', { count: changes.length })}
        description={t('admin.settings.reviewBody')}
      >
        <ul className="max-h-80 space-y-2 overflow-y-auto text-[13px]">
          {changes.map((change) => (
            <li key={change.key} className="rounded-md border border-border px-3 py-2">
              <p className="font-medium text-foreground">{change.label}</p>
              <p className="mt-0.5 break-all font-mono text-[12px]">
                <span className="text-destructive line-through">{change.before || '∅'}</span>
                <span className="px-1.5 text-muted">→</span>
                <span className="text-success">{change.after || '∅'}</span>
              </p>
            </li>
          ))}
        </ul>
        <div className="mt-4 flex justify-end gap-2">
          <Button variant="ghost" onClick={() => onOpenChange(false)}>
            {t('admin.common.cancel')}
          </Button>
          <Button loading={saving} onClick={onConfirm}>
            {t('admin.settings.confirmSave')}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
