'use client';

import { useEffect, useState, type CSSProperties } from 'react';
import { useI18n } from '@/lib/i18n';
import {
  fetchMailPreview,
  normalizeBreaks,
  type MailPreviewLanguage,
  type MailPreviewRequest,
  type MailPreviewResult,
} from '@/lib/mail-render';

const PREVIEW_DEBOUNCE_MS = 300;

interface PreviewState {
  status: 'loading' | 'ready' | 'error';
  result: MailPreviewResult | null;
}

/**
 * Renders a preview through the gateway (same renderer as the real send).
 * Debounced so typing in the editor does not issue a request per keystroke;
 * the last good render stays visible while the next one loads.
 */
export function useMailPreview(request: MailPreviewRequest, enabled = true): PreviewState {
  const { subject, body, designHtml, language, inviteId } = request;
  const key = JSON.stringify({ subject, body, designHtml, language, inviteId });
  const [settled, setSettled] = useState<{
    key: string | null;
    result: MailPreviewResult | null;
    failed: boolean;
  }>({ key: null, result: null, failed: false });

  useEffect(() => {
    if (!enabled) return;
    let cancelled = false;
    const timer = setTimeout(() => {
      fetchMailPreview(JSON.parse(key) as MailPreviewRequest)
        .then((result) => {
          if (!cancelled) setSettled({ key, result, failed: false });
        })
        .catch(() => {
          if (!cancelled) setSettled((prev) => ({ key, result: prev.result, failed: true }));
        });
    }, PREVIEW_DEBOUNCE_MS);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [enabled, key]);

  const status = settled.key !== key ? 'loading' : settled.failed ? 'error' : 'ready';
  return { status, result: settled.result };
}

interface MailPreviewFrameProps extends MailPreviewRequest {
  title: string;
  className?: string;
  style?: CSSProperties;
  scrolling?: 'no';
}

/** Sandboxed iframe showing the gateway-rendered mail. */
export function MailPreviewFrame({ title, className, style, scrolling, ...request }: MailPreviewFrameProps) {
  const { t } = useI18n();
  const state = useMailPreview(request);
  if (!state.result) {
    return (
      <div className={`flex items-center justify-center text-[12px] text-muted ${className ?? ''}`} style={style}>
        {state.status === 'error' ? t('mail.preview.error') : t('mail.preview.loading')}
      </div>
    );
  }
  return (
    <iframe
      title={title}
      className={className}
      style={style}
      scrolling={scrolling}
      sandbox=""
      srcDoc={state.result.html}
    />
  );
}

interface MailPreviewProps {
  subject: string;
  body: string;
  recipient?: string;
  designHtml?: string | null;
  language?: MailPreviewLanguage;
  inviteId?: string;
  /** Already-rendered HTML (a stored delivery) — shown as-is, never re-rendered. */
  renderedHtml?: string | null;
}

export function MailPreview({
  subject,
  body,
  recipient,
  designHtml,
  language = 'vi',
  inviteId,
  renderedHtml,
}: MailPreviewProps) {
  const { t } = useI18n();
  const isStored = renderedHtml !== undefined;
  const preview = useMailPreview({ subject, body, designHtml, language, inviteId }, !isStored);
  const fallbackSubject = language === 'en' ? 'Interview Invitation' : 'Thư mời phỏng vấn';
  // Show the subject exactly as the renderer filled it in, once available.
  const shownSubject =
    (!isStored && preview.result?.subject) || normalizeBreaks(subject) || fallbackSubject;
  const frameClass = 'h-[38rem] w-full border-0 bg-white';
  const liveHtml = isStored ? renderedHtml : preview.result?.html;

  return (
    <div className="overflow-hidden rounded-xl border border-border bg-white shadow-sm">
      <div className="flex flex-wrap items-center justify-between border-b border-border/70 bg-surface-raised/60 px-4 py-2 text-[12px] text-muted">
        <span className="font-medium text-foreground truncate max-w-md">{shownSubject}</span>
        <span className="text-[11px]">{recipient ? `To: ${recipient}` : t('mail.preview.mode')}</span>
      </div>
      {liveHtml ? (
        <iframe title={shownSubject} className={frameClass} sandbox="" srcDoc={liveHtml} />
      ) : isStored ? (
        // Legacy text-only delivery: there is no HTML part to show.
        <pre className="h-[38rem] w-full overflow-auto whitespace-pre-wrap p-4 text-[13px] text-foreground">{body}</pre>
      ) : (
        <div className="flex h-[38rem] items-center justify-center text-[12px] text-muted">
          {preview.status === 'error' ? t('mail.preview.error') : t('mail.preview.loading')}
        </div>
      )}
    </div>
  );
}
