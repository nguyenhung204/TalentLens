'use client';

import { useEffect, useState } from 'react';
import { useParams, usePathname, useRouter } from 'next/navigation';
import Link from 'next/link';
import { useAuthStore } from '@/stores/auth-store';
import { useI18n } from '@/lib/i18n';
import {
  detectBrowserCapabilities,
  findCapabilityGaps,
  isScreenRequiredFor,
  type BrowserCapabilities,
  type CapabilityGap,
} from '@/lib/browser-capabilities';
import { DesktopOnlyGate } from '@/components/desktop-only-gate';

/** Guidance key per missing capability (namespace room.compat.*). */
const GAP_COPY: Record<CapabilityGap, { title: string; hint: string }> = {
  media_recorder: { title: 'room.compat.gapRecorder', hint: 'room.compat.gapRecorderHint' },
  get_user_media: { title: 'room.compat.gapCamera', hint: 'room.compat.gapCameraHint' },
  audio_context: { title: 'room.compat.gapAudio', hint: 'room.compat.gapAudioHint' },
  web_socket: { title: 'room.compat.gapNetwork', hint: 'room.compat.gapNetworkHint' },
  screen_capture: { title: 'room.compat.gapScreen', hint: 'room.compat.gapScreenHint' },
};

interface CompatState {
  caps: BrowserCapabilities;
  gaps: CapabilityGap[];
}

export default function InterviewLayout({ children }: { children: React.ReactNode }) {
  return (
    // <body> is `overflow-hidden`; this is the route group's scroll container
    // (compat notice, completion page, and the room on short viewports).
    <div className="h-full overflow-y-auto">
      <DesktopOnlyGate>
        <InterviewShell>{children}</InterviewShell>
      </DesktopOnlyGate>
    </div>
  );
}

function InterviewShell({ children }: { children: React.ReactNode }) {
  const router = useRouter();
  const pathname = usePathname();
  const params = useParams<{ sessionId?: string }>();
  const { t } = useI18n();
  const [authChecked, setAuthChecked] = useState(false);
  const [compat, setCompat] = useState<CompatState | null>(null);
  const restoreSession = useAuthStore((s) => s.restoreSession);
  const sessionId = typeof params?.sessionId === 'string' ? params.sessionId : null;
  // The completion page needs no capture devices.
  const needsCapture = !(pathname ?? '').endsWith('/complete');

  useEffect(() => {
    let active = true;
    // The session cookie is httpOnly, so the API is the only source of truth.
    // restoreSession is shared with every guard, preventing parallel probes.
    restoreSession().then((hasSession) => {
      if (!active) return;
      if (!hasSession) {
        router.replace('/login');
        return;
      }
      // Feature detection runs on the client only (no hydration mismatch).
      const caps = detectBrowserCapabilities();
      setCompat({
        caps,
        gaps: findCapabilityGaps(caps, { screenRequired: isScreenRequiredFor(sessionId) }),
      });
      setAuthChecked(true);
    });
    return () => {
      active = false;
    };
  }, [restoreSession, router, sessionId]);

  if (!authChecked || !compat) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-background">
        <div className="animate-pulse text-muted text-sm">{t('common.loading')}</div>
      </div>
    );
  }

  if (needsCapture && compat.gaps.length > 0) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-background px-4 py-8">
        <div
          role="alert"
          className="w-full max-w-md rounded-lg border border-border bg-surface p-6 sm:p-8"
        >
          <div className="mx-auto mb-4 flex h-10 w-10 items-center justify-center rounded-full bg-warning/10">
            <svg className="h-5 w-5 text-warning" fill="none" viewBox="0 0 24 24" strokeWidth={1.5} stroke="currentColor" aria-hidden="true">
              <path strokeLinecap="round" strokeLinejoin="round" d="M12 9v3.75m-9.303 3.376c-.866 1.5.217 3.374 1.948 3.374h14.71c1.73 0 2.813-1.874 1.948-3.374L13.949 3.378c-.866-1.5-3.032-1.5-3.898 0L2.697 16.126ZM12 15.75h.007v.008H12v-.008Z" />
            </svg>
          </div>
          <h1 className="mb-2 text-center text-base font-semibold text-foreground">
            {t('room.compat.title')}
          </h1>
          <p className="mb-4 text-center text-sm text-muted">
            {compat.caps.isIOS && compat.gaps.includes('screen_capture')
              ? t('room.compat.iosDetail')
              : t('room.compat.detail')}
          </p>
          <ul className="mb-4 space-y-3" role="list">
            {compat.gaps.map((gap) => (
              <li key={gap} className="rounded-md border border-border bg-foreground/[0.03] p-3">
                <p className="text-sm font-medium text-foreground">{t(GAP_COPY[gap].title)}</p>
                <p className="mt-1 text-xs text-muted">{t(GAP_COPY[gap].hint)}</p>
              </li>
            ))}
          </ul>
          <p className="text-center text-xs text-muted">{t('room.compat.recommended')}</p>
        </div>
      </div>
    );
  }

  return (
    <div className="flex min-h-screen flex-col bg-background">
      <header className="flex h-14 shrink-0 items-center border-b border-border bg-surface px-6">
        <nav aria-label="Main navigation">
          <Link
            href="/"
            className="flex items-center gap-2 text-sm font-semibold tracking-tight text-foreground hover:text-accent transition-colors rounded"
          >
            <div className="flex h-6 w-6 items-center justify-center rounded bg-accent">
              <span className="text-[10px] font-bold text-white">AI</span>
            </div>
            TalentLens
          </Link>
        </nav>
      </header>
      <main id="main-content" className="flex flex-1 flex-col">{children}</main>
    </div>
  );
}
