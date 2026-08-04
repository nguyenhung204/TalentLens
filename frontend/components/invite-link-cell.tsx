'use client';

import { useState } from 'react';
import { Check, CopySimple } from '@phosphor-icons/react';
import { useI18n } from '@/lib/i18n';
import { showToast } from '@/components/toast-stack';

interface InviteLinkCellProps {
  url: string;
  /** Unique key for copied feedback (e.g. candidate id). */
  copyKey: string;
}

/** Full invite URL with a compact copy icon beside it. */
export function InviteLinkCell({ url, copyKey }: InviteLinkCellProps) {
  const { t } = useI18n();
  const [copied, setCopied] = useState(false);

  async function handleCopy() {
    try {
      await navigator.clipboard.writeText(url);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2000);
    } catch {
      showToast('Could not copy — copy the link manually.', 'warning');
    }
  }

  return (
    <div className="flex min-w-0 max-w-[18rem] items-center gap-1.5">
      <a
        href={url}
        target="_blank"
        rel="noopener noreferrer"
        className="min-w-0 truncate font-mono text-xs text-accent hover:underline"
        title={url}
        onClick={(e) => e.stopPropagation()}
      >
        {url}
      </a>
      <button
        type="button"
        onClick={(e) => {
          e.stopPropagation();
          void handleCopy();
        }}
        className="inline-flex shrink-0 rounded p-1 text-muted transition-colors hover:bg-foreground/5 hover:text-foreground"
        aria-label={t('campaigns.copyLink')}
        title={copied ? 'Copied' : t('campaigns.copyLink')}
        data-copy-key={copyKey}
      >
        {copied ? (
          <Check size={14} weight="bold" className="text-success" aria-hidden />
        ) : (
          <CopySimple size={14} aria-hidden />
        )}
      </button>
    </div>
  );
}
