'use client';

import { useCallback, useEffect, useState } from 'react';
import { X } from '@phosphor-icons/react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { EmptyState } from '@/components/ui/empty-state';
import { Field, Input, Textarea } from '@/components/ui/input';
import { Skeleton } from '@/components/ui/skeleton';
import { confirmModal } from '@/components/confirm-dialog';
import { showToast } from '@/components/toast-stack';
import {
  ErrorBanner,
  PageHeader,
  enumLabel,
  formatDateTime,
  useUnsavedChangesGuard,
} from '@/components/admin/admin-ui';
import {
  createMailDesignDraft,
  createMailDesignVersion,
  listAdminMailDesigns,
  releaseMailDesign,
  updateMailDesignDraft,
} from '@/features/mail/api';
import type { MailDesignVersion } from '@/features/mail/types';
import { useI18n } from '@/lib/i18n';

/** Starter markup follows the admin's UI language (the CTA label is visible text). */
function starterHtml(lang: string, ctaLabel: string): string {
  return `<!doctype html>
<html lang="${lang}">
  <body style="font-family:Arial,sans-serif">
    <main style="max-width:640px;margin:auto;padding:32px">
      <div>{{content_body}}</div>
      <p><a href="{{interview_url}}">${ctaLabel}</a></p>
    </main>
  </body>
</html>`;
}

interface DraftForm {
  name: string;
  style: string;
  html: string;
}


/** Access is enforced by the admin layout (AdminGuard). */
export default function AdminMailDesignsPage() {
  const { t, locale } = useI18n();
  const EMPTY_FORM: DraftForm = {
    name: '',
    style: 'clean',
    html: starterHtml(locale, t('adminMailDesigns.starterCta')),
  };
  const [items, setItems] = useState<MailDesignVersion[] | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  /** null = list view; 'new' = new design; otherwise the draft being edited. */
  const [editing, setEditing] = useState<MailDesignVersion | 'new' | null>(null);
  const [form, setForm] = useState<DraftForm>(EMPTY_FORM);
  /** Snapshot of the form as last opened/saved, to detect unsaved edits. */
  const [baseline, setBaseline] = useState<DraftForm>(EMPTY_FORM);
  const [busy, setBusy] = useState(false);
  const formDirty =
    editing !== null &&
    (form.name !== baseline.name || form.style !== baseline.style || form.html !== baseline.html);
  useUnsavedChangesGuard(formDirty && !busy, t('admin.designs.leaveConfirm'));

  const errorText = useCallback(
    (error: unknown) => (error instanceof Error ? error.message : t('admin.designs.actionError')),
    [t],
  );

  // State is written only in promise callbacks (react-hooks/set-state-in-effect).
  const reload = useCallback(
    () =>
      listAdminMailDesigns().then(
        (next) => {
          setItems(next);
          setLoadError(null);
        },
        (error: unknown) => setLoadError(errorText(error)),
      ),
    [errorText],
  );

  useEffect(() => {
    void reload();
  }, [reload]);

  function openEditor(item?: MailDesignVersion) {
    const next = item ? { name: item.design_name, style: item.style, html: item.html } : EMPTY_FORM;
    setEditing(item ?? 'new');
    setForm(next);
    setBaseline(next);
  }

  async function closeEditor() {
    if (formDirty) {
      const ok = await confirmModal({
        title: t('admin.designs.discardTitle'),
        description: t('admin.designs.leaveConfirm'),
        confirmText: t('admin.designs.discardConfirm'),
        cancelText: t('admin.designs.keepEditing'),
        variant: 'destructive',
      });
      if (!ok) return;
    }
    setEditing(null);
  }

  async function save() {
    if (!form.name.trim() || !form.html.trim()) return;
    setBusy(true);
    try {
      const saved =
        editing && editing !== 'new'
          ? await updateMailDesignDraft(editing.id, form)
          : await createMailDesignDraft({ ...form, language: locale });
      setEditing(saved);
      setBaseline(form);
      showToast(t('admin.designs.saved'), 'success');
      await reload();
    } catch (error) {
      showToast(errorText(error), 'error');
    } finally {
      setBusy(false);
    }
  }

  async function release(item: MailDesignVersion) {
    const ok = await confirmModal({
      title: t('admin.designs.releaseTitle', { name: item.design_name }),
      description: t('admin.designs.releaseBody'),
      confirmText: t('mail.admin.release'),
      cancelText: t('admin.common.cancel'),
      variant: 'primary',
    });
    if (!ok) return;
    try {
      await releaseMailDesign(item.id);
      showToast(t('admin.designs.releasedToast'), 'success');
      await reload();
    } catch (error) {
      showToast(errorText(error), 'error');
    }
  }

  async function nextVersion(designId: string) {
    try {
      openEditor(await createMailDesignVersion(designId));
    } catch (error) {
      showToast(errorText(error), 'error');
    }
  }

  return (
    <div>
      <PageHeader
        title={t('mail.admin.title')}
        subtitle={t('admin.designs.subtitle')}
        actions={
          !editing && (
            <Button size="sm" onClick={() => openEditor()}>
              {t('mail.admin.newDraft')}
            </Button>
          )
        }
      />

      {loadError && <ErrorBanner message={loadError} onRetry={() => void reload()} />}

      {editing ? (
        <Card className="space-y-4">
          <div className="flex items-center justify-between">
            <h2 className="font-semibold">
              {editing === 'new' ? t('mail.admin.newDraft') : `${editing.design_name} · v${editing.version_number}`}
            </h2>
            <Button size="xs" variant="ghost" aria-label={t('admin.common.close')} onClick={() => void closeEditor()}>
              <X size={14} aria-hidden="true" />
            </Button>
          </div>
          <div className="grid gap-4 lg:grid-cols-2">
            <div className="space-y-3">
              <Field label={t('admin.designs.name')} htmlFor="design-name" required>
                <Input id="design-name" value={form.name}
                  onChange={(e) => setForm((f) => ({ ...f, name: e.target.value }))} />
              </Field>
              <Field label={t('admin.designs.style')} htmlFor="design-style" hint={t('admin.designs.styleHint')}>
                <Input id="design-style" value={form.style}
                  onChange={(e) => setForm((f) => ({ ...f, style: e.target.value }))} />
              </Field>
              <Field label={t('admin.designs.html')} htmlFor="design-html" hint={t('admin.designs.htmlHint')} required>
                <Textarea id="design-html" value={form.html} spellCheck={false}
                  className="min-h-72 w-full font-mono text-xs"
                  onChange={(e) => setForm((f) => ({ ...f, html: e.target.value }))} />
              </Field>
              <Button loading={busy} disabled={!form.name.trim() || !form.html.trim()} onClick={() => void save()}>
                {t('mail.editor.saveDesign')}
              </Button>
            </div>
            <div className="space-y-1.5">
              <p className="text-[12px] font-medium uppercase tracking-wide text-muted">{t('admin.designs.preview')}</p>
              {/* Empty sandbox: no scripts, forms or same-origin access for untrusted HTML. */}
              <iframe
                title={t('admin.designs.preview')}
                sandbox=""
                srcDoc={form.html}
                className="h-[480px] w-full rounded-md border border-border bg-white"
              />
            </div>
          </div>
        </Card>
      ) : items === null && !loadError ? (
        <div className="grid gap-3">{[1, 2].map((i) => <Skeleton key={i} className="h-16 w-full" />)}</div>
      ) : items && items.length === 0 ? (
        <EmptyState
          title={t('admin.designs.empty')}
          description={t('admin.designs.emptyHint')}
          action={<Button size="sm" onClick={() => openEditor()}>{t('mail.admin.newDraft')}</Button>}
        />
      ) : (
        <div className="grid gap-3">
          {(items ?? []).map((item) => (
            <Card key={item.id}>
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div>
                  <p className="font-medium">{item.design_name}</p>
                  <p className="mt-1 flex flex-wrap items-center gap-2 text-xs text-muted">
                    <span>v{item.version_number} · {enumLabel(t, 'admin.designs.styleLabel', item.style)}</span>
                    <Badge variant={item.status === 'RELEASED' ? 'success' : 'neutral'}>
                      {item.status === 'RELEASED' ? t('mail.admin.released') : t('mail.admin.draft')}
                    </Badge>
                    {item.released_at && <span>{formatDateTime(item.released_at, locale)}</span>}
                  </p>
                </div>
                <div className="flex gap-2">
                  {item.status === 'DRAFT' ? (
                    <>
                      <Button size="xs" variant="secondary" onClick={() => openEditor(item)}>
                        {t('mail.editor.designTitle')}
                      </Button>
                      <Button size="xs" onClick={() => void release(item)}>
                        {t('mail.admin.release')}
                      </Button>
                    </>
                  ) : (
                    <Button size="xs" variant="secondary" onClick={() => void nextVersion(item.design_id)}>
                      {t('mail.admin.newVersion')}
                    </Button>
                  )}
                </div>
              </div>
            </Card>
          ))}
        </div>
      )}
    </div>
  );
}
