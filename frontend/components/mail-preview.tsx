'use client';

import { useMemo } from 'react';
import {
  normalizeBreaks,
  renderFullMailHtml,
  stripDuplicateInterviewPrompt,
} from '@/lib/mail-render';

interface MailPreviewProps {
  subject: string;
  body: string;
  recipient?: string;
  expiresAt?: string | null;
  designHtml?: string | null;
  language?: 'vi' | 'en';
}

export function MailPreview({
  subject,
  body,
  recipient,
  expiresAt,
  designHtml,
  language = 'vi',
}: MailPreviewProps) {
  const normalizedSubject = normalizeBreaks(subject) || (language === 'en' ? 'Interview Invitation' : 'Thư mời phỏng vấn');

  const renderedHtml = useMemo(() => {
    return renderFullMailHtml(designHtml, body, {
      expires_at: expiresAt ? new Date(expiresAt).toLocaleDateString(language === 'vi' ? 'vi-VN' : 'en-US') : '2026-09-11',
      language,
    });
  }, [designHtml, body, expiresAt, language]);

  return (
    <div className="overflow-hidden rounded-xl border border-border bg-white shadow-sm">
      {/* Top summary bar */}
      <div className="flex flex-wrap items-center justify-between border-b border-border/70 bg-surface-raised/60 px-4 py-2 text-[12px] text-muted">
        <span className="font-medium text-foreground truncate max-w-md">
          {normalizedSubject}
        </span>
        <span className="text-[11px]">
          {recipient ? `To: ${recipient}` : 'Preview mode'}
        </span>
      </div>

      {/* Email render viewport */}
      <iframe
        title={normalizedSubject}
        className="h-[38rem] w-full border-0 bg-white"
        sandbox=""
        srcDoc={renderedHtml}
      />
    </div>
  );
}
