'use client';

import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent } from '@/components/ui/dialog';
import { Textarea } from '@/components/ui/input';
import { showToast } from '@/components/toast-stack';
import { lockUser } from '@/features/admin/users-api';
import { LOCK_REASON_MAX, LOCK_REASON_MIN, type AdminUserView } from '@/features/admin/users-types';
import { useI18n } from '@/lib/i18n';
import { adminErrorText } from './admin-error-text';

interface Props {
  user: AdminUserView | null;
  onClose: () => void;
  onLocked: () => void;
}

/** Lock confirmation with a mandatory reason (3–500 characters). */
export function LockUserDialog({ user, onClose, onLocked }: Props) {
  const { t } = useI18n();
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const trimmed = reason.trim();
  const valid = trimmed.length >= LOCK_REASON_MIN && trimmed.length <= LOCK_REASON_MAX;

  function close() {
    setReason('');
    onClose();
  }

  async function submit() {
    if (!user || !valid) return;
    setBusy(true);
    try {
      const result = await lockUser(user.id, trimmed);
      showToast(
        result.sessionRevocation === 'deferred'
          ? t('adminConsole.users.lockedDeferred')
          : t('adminConsole.users.locked'),
        result.sessionRevocation === 'deferred' ? 'info' : 'success',
      );
      onLocked();
      close();
    } catch (e) {
      showToast(adminErrorText(t, e, 'adminConsole.users.actionError'), 'error');
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog open={user !== null} onOpenChange={(open) => !open && close()}>
      <DialogContent
        title={t('adminConsole.users.lockTitle', { email: user?.email ?? '' })}
        description={t('adminConsole.users.lockBody')}
      >
        <label htmlFor="lock-reason" className="mb-1 block text-[12px] font-medium text-muted">
          {t('adminConsole.users.lockReason')}
        </label>
        <Textarea
          id="lock-reason"
          rows={3}
          maxLength={LOCK_REASON_MAX}
          value={reason}
          onChange={(e) => setReason(e.target.value)}
        />
        <p className="mt-1 text-[12px] text-muted">{t('adminConsole.users.lockReasonHint')}</p>
        <div className="mt-4 flex justify-end gap-2">
          <Button variant="secondary" size="sm" onClick={close}>
            {t('admin.common.cancel')}
          </Button>
          <Button variant="destructive" size="sm" disabled={!valid} loading={busy} onClick={() => void submit()}>
            {t('adminConsole.users.lock')}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
