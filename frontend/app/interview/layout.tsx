'use client';

import { useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import Link from 'next/link';
import { useAuthStore } from '@/stores/auth-store';

interface CompatibilityResult {
  webAudio: boolean;
  webSocket: boolean;
  mediaDevices: boolean;
}

function checkBrowserCompatibility(): CompatibilityResult {
  const webAudio =
    typeof window.AudioContext !== 'undefined' ||
    typeof (window as unknown as { webkitAudioContext: unknown }).webkitAudioContext !== 'undefined';
  const webSocket = typeof WebSocket !== 'undefined';
  const mediaDevices =
    typeof navigator !== 'undefined' &&
    !!navigator.mediaDevices &&
    typeof navigator.mediaDevices.getUserMedia === 'function';

  return { webAudio, webSocket, mediaDevices };
}

function getMissingCapabilities(result: CompatibilityResult): string[] {
  const missing: string[] = [];
  if (!result.webAudio) missing.push('Web Audio API');
  if (!result.webSocket) missing.push('WebSocket');
  if (!result.mediaDevices) missing.push('Media Devices (getUserMedia)');
  return missing;
}

export default function InterviewLayout({ children }: { children: React.ReactNode }) {
  const router = useRouter();
  const [authChecked, setAuthChecked] = useState(false);
  const restoreSession = useAuthStore((s) => s.restoreSession);

  const { status, missingApis } = (() => {
    if (typeof window === 'undefined') {
      return { status: 'loading' as const, missingApis: [] as string[] };
    }
    const compatibility = checkBrowserCompatibility();
    const missing = getMissingCapabilities(compatibility);
    return {
      status: (missing.length > 0 ? 'incompatible' : 'compatible') as 'compatible' | 'incompatible',
      missingApis: missing,
    };
  })();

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
      setAuthChecked(true);
    });
    return () => {
      active = false;
    };
  }, [restoreSession, router]);

  if (!authChecked) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-background">
        <div className="animate-pulse text-muted text-sm">Loading...</div>
      </div>
    );
  }

  if (status === 'incompatible') {
    return (
      <div className="flex min-h-screen items-center justify-center bg-background px-4">
        <div className="max-w-md w-full rounded-lg border border-border bg-surface p-8 text-center">
          <div className="mx-auto mb-4 flex h-10 w-10 items-center justify-center rounded-full bg-red-50 dark:bg-red-500/10">
            <svg className="h-5 w-5 text-red-500 dark:text-red-400" fill="none" viewBox="0 0 24 24" strokeWidth={1.5} stroke="currentColor" aria-hidden="true">
              <path strokeLinecap="round" strokeLinejoin="round" d="M12 9v3.75m-9.303 3.376c-.866 1.5.217 3.374 1.948 3.374h14.71c1.73 0 2.813-1.874 1.948-3.374L13.949 3.378c-.866-1.5-3.032-1.5-3.898 0L2.697 16.126ZM12 15.75h.007v.008H12v-.008Z" />
            </svg>
          </div>

          <h1 className="mb-2 text-base font-semibold text-foreground">Browser Not Compatible</h1>
          <p className="mb-4 text-sm text-muted">
            Your browser does not support required features for the interview.
          </p>

          <div className="mb-4 rounded-md bg-foreground/[0.03] border border-border p-4 text-left">
            <p className="mb-2 text-xs font-medium uppercase tracking-wide text-muted">Missing capabilities</p>
            <ul className="space-y-1" role="list">
              {missingApis.map((api) => (
                <li key={api} className="flex items-center gap-2 text-sm text-red-600 dark:text-red-400">
                  <span aria-hidden="true">✕</span>
                  {api}
                </li>
              ))}
            </ul>
          </div>

          <div className="rounded-md bg-foreground/[0.03] border border-border p-4 text-left">
            <p className="mb-2 text-xs font-medium uppercase tracking-wide text-muted">Recommended browsers</p>
            <ul className="space-y-1 text-sm text-foreground" role="list">
              <li>Chrome 90+</li>
              <li>Firefox 90+</li>
              <li>Safari 15+</li>
              <li>Edge 90+</li>
            </ul>
          </div>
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
