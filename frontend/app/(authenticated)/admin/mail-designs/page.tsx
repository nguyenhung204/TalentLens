'use client';

import { useEffect, useState } from 'react';
import { AdminGuard } from '@/components/admin-guard';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { showToast } from '@/components/toast-stack';
import { createMailDesignDraft, createMailDesignVersion, listAdminMailDesigns, releaseMailDesign, updateMailDesignDraft } from '@/features/mail/api';
import type { MailDesignVersion } from '@/features/mail/types';
import { useI18n } from '@/lib/i18n';

const starterHtml = '<!doctype html><html><body style="font-family:Arial,sans-serif"><main style="max-width:640px;margin:auto;padding:32px"><div>{{content_body}}</div><p><a href="{{interview_url}}">Start interview</a></p></main></body></html>';

function Manager() {
  const { t, locale } = useI18n();
  const [items, setItems] = useState<MailDesignVersion[]>([]);
  const [draft, setDraft] = useState<MailDesignVersion | null>(null);
  const [name, setName] = useState('');
  const [html, setHtml] = useState(starterHtml);
  const [style, setStyle] = useState('clean');
  const [busy, setBusy] = useState(false);
  const reload = () => void listAdminMailDesigns().then(setItems).catch((error: unknown) => showToast(error instanceof Error ? error.message : t('mail.delivery.failed'), 'error'));
  useEffect(reload, [t]);
  function begin(item?: MailDesignVersion) { setDraft(item ?? null); setName(item?.design_name ?? ''); setHtml(item?.html ?? starterHtml); setStyle(item?.style ?? 'clean'); }
  async function save() { if (!name.trim() || !html.trim()) return; setBusy(true); try { const saved = draft ? await updateMailDesignDraft(draft.id, { name, html, style }) : await createMailDesignDraft({ name, html, style, language: locale }); setDraft(saved); reload(); } catch (error) { showToast(error instanceof Error ? error.message : t('mail.delivery.failed'), 'error'); } finally { setBusy(false); } }
  async function release(id: string) { try { await releaseMailDesign(id); reload(); } catch (error) { showToast(error instanceof Error ? error.message : t('mail.delivery.failed'), 'error'); } }
  async function nextVersion(designId: string) { try { begin(await createMailDesignVersion(designId)); } catch (error) { showToast(error instanceof Error ? error.message : t('mail.delivery.failed'), 'error'); } }
  return <div className="space-y-6"><header className="flex items-center justify-between"><h1 className="text-[24px] font-semibold">{t('mail.admin.title')}</h1><Button size="sm" onClick={() => begin()}>{t('mail.admin.newDraft')}</Button></header>{draft ? <Card className="space-y-4"><div className="flex justify-between"><h2 className="font-semibold">{t('mail.admin.draft')}</h2><Button size="xs" variant="ghost" onClick={() => setDraft(null)}>×</Button></div><input className="field-control w-full" value={name} onChange={(event) => setName(event.target.value)} /><input className="field-control w-full" value={style} onChange={(event) => setStyle(event.target.value)} /><textarea className="field-control min-h-72 w-full font-mono text-xs" value={html} onChange={(event) => setHtml(event.target.value)} /><Button loading={busy} onClick={() => void save()}>{t('mail.editor.saveDesign')}</Button></Card> : <div className="grid gap-3">{items.map((item) => <Card key={item.id}><div className="flex flex-wrap items-center justify-between gap-3"><div><p className="font-medium">{item.design_name}</p><p className="mt-1 text-xs text-muted">v{item.version_number} · {item.style} · {item.status === 'RELEASED' ? t('mail.admin.released') : t('mail.admin.draft')}</p></div><div className="flex gap-2">{item.status === 'DRAFT' ? <><Button size="xs" variant="secondary" onClick={() => begin(item)}>{t('mail.editor.designTitle')}</Button><Button size="xs" onClick={() => void release(item.id)}>{t('mail.admin.release')}</Button></> : <Button size="xs" variant="secondary" onClick={() => void nextVersion(item.design_id)}>{t('mail.admin.newVersion')}</Button>}</div></div></Card>)}</div>}</div>;
}

export default function AdminMailDesignsPage() { return <AdminGuard><Manager /></AdminGuard>; }
