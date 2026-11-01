'use client';

import { useEffect, useLayoutEffect, useState } from 'react';
import { Check, Copy, Desktop, ShareNetwork } from '@phosphor-icons/react';
import { useI18n } from '@/lib/i18n';
import { isMobileDevice } from '@/lib/browser-capabilities';
import { Button } from '@/components/ui/button';
import { LanguageSwitcher } from '@/components/language-switcher';

// useLayoutEffect warns during SSR. It runs before the first client paint, so
// a phone sees the block screen as soon as the page hydrates (the server HTML
// of the page underneath can still flash briefly before that).
const useIsomorphicLayoutEffect = typeof window === 'undefined' ? useEffect : useLayoutEffect;

/**
 * The product is desktop-only: the interview needs screen recording and
 * fullscreen proctoring, and HR/admin tools are dense tables. On a phone or
 * tablet we stop here with a clear explanation and a way to carry the link
 * over to a computer, instead of letting people fail halfway through.
 */
export function DesktopOnlyGate({ children }: { children: React.ReactNode }) {
  const [blocked, setBlocked] = useState(false);

  useIsomorphicLayoutEffect(() => {
    setBlocked(isMobileDevice(window.navigator));
  }, []);

  return blocked ? <DesktopOnlyScreen /> : <>{children}</>;
}

function DesktopOnlyScreen() {
  const { t } = useI18n();
  const [copied, setCopied] = useState(false);
  const canShare = typeof navigator !== 'undefined' && typeof navigator.share === 'function';

  const copyLink = async () => {
    try {
      await navigator.clipboard.writeText(window.location.href);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2500);
    } catch {
      // Clipboard can be blocked in in-app browsers; the URL stays selectable below.
    }
  };

  const shareLink = async () => {
    try {
      await navigator.share({ title: document.title, url: window.location.href });
    } catch {
      // Dismissing the share sheet rejects; nothing to recover.
    }
  };

  return (
    <main
      id="main-content"
      className="flex min-h-dvh flex-col bg-background px-5 py-6"
    >
      <div className="flex justify-end">
        <LanguageSwitcher />
      </div>
      <div className="mx-auto flex w-full max-w-sm flex-1 flex-col justify-center text-center">
        <div className="mx-auto mb-5 flex h-14 w-14 items-center justify-center rounded-full bg-accent/10">
          <Desktop size={28} weight="duotone" className="text-accent" aria-hidden="true" />
        </div>
        <h1 className="text-lg font-semibold text-foreground">{t('desktopOnly.title')}</h1>
        <p className="mt-2 text-sm leading-relaxed text-muted">{t('desktopOnly.body')}</p>

        <ul className="mt-5 space-y-2 rounded-lg border border-border bg-surface p-4 text-left text-sm text-foreground">
          <li className="flex gap-2">
            <Check size={16} weight="bold" className="mt-0.5 shrink-0 text-success" aria-hidden="true" />
            {t('desktopOnly.reqComputer')}
          </li>
          <li className="flex gap-2">
            <Check size={16} weight="bold" className="mt-0.5 shrink-0 text-success" aria-hidden="true" />
            {t('desktopOnly.reqDevices')}
          </li>
          <li className="flex gap-2">
            <Check size={16} weight="bold" className="mt-0.5 shrink-0 text-success" aria-hidden="true" />
            {t('desktopOnly.reqBrowser')}
          </li>
        </ul>

        <div className="mt-5 flex flex-col gap-2">
          <Button
            type="button"
            size="lg"
            onClick={copyLink}
            leftIcon={copied ? <Check size={18} weight="bold" /> : <Copy size={18} />}
          >
            {copied ? t('desktopOnly.copied') : t('desktopOnly.copyLink')}
          </Button>
          {canShare && (
            <Button
              type="button"
              size="lg"
              variant="secondary"
              onClick={shareLink}
              leftIcon={<ShareNetwork size={18} />}
            >
              {t('desktopOnly.share')}
            </Button>
          )}
        </div>
        <p role="status" className="sr-only">
          {copied ? t('desktopOnly.copied') : ''}
        </p>

        <p className="mt-5 text-xs leading-relaxed text-muted">{t('desktopOnly.noComputer')}</p>
      </div>
    </main>
  );
}
