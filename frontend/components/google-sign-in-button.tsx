'use client';

import { useEffect, useRef, useState } from 'react';
import { useI18n } from '@/lib/i18n';
import { apiFetch } from '@/lib/api-client';

const GSI_SRC = 'https://accounts.google.com/gsi/client';

interface GoogleIdApi {
  initialize: (config: {
    client_id: string;
    callback: (response: { credential?: string }) => void;
    ux_mode?: 'popup';
    auto_select?: boolean;
  }) => void;
  renderButton: (parent: HTMLElement, options: Record<string, unknown>) => void;
}

declare global {
  interface Window {
    google?: { accounts?: { id?: GoogleIdApi } };
  }
}

function loadGsi(): Promise<GoogleIdApi> {
  const ready = () => window.google?.accounts?.id;
  const existing = ready();
  if (existing) return Promise.resolve(existing);
  return new Promise((resolve, reject) => {
    const done = () => {
      const api = ready();
      if (api) resolve(api);
      else reject(new Error('Google Identity Services unavailable'));
    };
    let script = document.querySelector<HTMLScriptElement>(`script[src="${GSI_SRC}"]`);
    if (!script) {
      script = document.createElement('script');
      script.src = GSI_SRC;
      script.async = true;
      document.head.appendChild(script);
    }
    script.addEventListener('load', done, { once: true });
    script.addEventListener('error', () => reject(new Error('Google script failed')), { once: true });
  });
}

interface Props {
  /** Receives the Google ID token; the page sends it to `/auth/google`. */
  onCredential: (credential: string) => void;
  disabled?: boolean;
  /** `signup_with` on the register page, `signin_with` (default) on login. */
  mode?: 'signin' | 'signup';
}

/**
 * Google's own "Sign in with Google" button (brand-compliant, localized by
 * Google). Renders nothing unless the gateway reports Google as configured,
 * so a blank `GOOGLE_CLIENT_ID` leaves password login untouched.
 */
export function GoogleSignInButton({ onCredential, disabled = false, mode = 'signin' }: Props) {
  const { locale } = useI18n();
  const hostRef = useRef<HTMLDivElement>(null);
  const callbackRef = useRef(onCredential);
  const [clientId, setClientId] = useState<string | null>(null);

  useEffect(() => {
    callbackRef.current = onCredential;
  }, [onCredential]);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const response = await apiFetch('/auth/google/config');
        if (!response.ok) return;
        const config = (await response.json()) as { enabled?: boolean; clientId?: string | null };
        if (!cancelled && config.enabled && config.clientId) setClientId(config.clientId);
      } catch {
        // Config unreachable: stay hidden, password login still works.
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    if (!clientId) return;
    let cancelled = false;
    loadGsi()
      .then((api) => {
        if (cancelled || !hostRef.current) return;
        api.initialize({
          client_id: clientId,
          callback: ({ credential }) => {
            if (credential) callbackRef.current(credential);
          },
          ux_mode: 'popup',
          auto_select: false,
        });
        hostRef.current.replaceChildren();
        api.renderButton(hostRef.current, {
          type: 'standard',
          theme: 'outline',
          size: 'large',
          shape: 'rectangular',
          text: mode === 'signup' ? 'signup_with' : 'signin_with',
          logo_alignment: 'left',
          width: 360,
          locale,
        });
      })
      .catch(() => {
        // Script blocked or offline: the button simply does not appear.
      });
    return () => {
      cancelled = true;
    };
  }, [clientId, locale, mode]);

  if (!clientId) return null;
  return (
    <div
      ref={hostRef}
      data-testid="google-signin"
      aria-disabled={disabled}
      className={disabled ? 'pointer-events-none opacity-60' : undefined}
    />
  );
}
