/**
 * Browser capability detection for the interview room. Feature detection
 * only — never UA-sniff a browser. The one exception is iOS/iPadOS, which is
 * a platform (every iOS browser is WebKit, none can share the screen), and
 * iPadOS reports a desktop Mac UA, so it is recognised by touch support.
 */

export interface BrowserCapabilities {
  /** MediaRecorder exists and can record at least one container we accept. */
  mediaRecorder: boolean;
  recorderWebm: boolean;
  recorderMp4: boolean;
  getUserMedia: boolean;
  audioContext: boolean;
  webSocket: boolean;
  /** Screen sharing (absent on every iOS/iPadOS browser). */
  getDisplayMedia: boolean;
  /** Element fullscreen, standard or webkit-prefixed (absent on iPhone). */
  elementFullscreen: boolean;
  isIOS: boolean;
}

/** A capability the interview cannot run without, in display order. */
export type CapabilityGap =
  | 'media_recorder'
  | 'get_user_media'
  | 'audio_context'
  | 'web_socket'
  | 'screen_capture';

/**
 * Session-level capture flags shown to HR (product decisions #2/#3):
 * the session ran, but with weaker proctoring than a desktop browser.
 */
export type CaptureFlag =
  | 'screen_capture_unavailable'
  | 'fullscreen_unavailable'
  | 'screen_surface_unverified'
  | 'vision_unavailable';

interface CapabilityOptions {
  /** Campaign requires screen recording (`screen_record_optional = false`). */
  screenRequired: boolean;
}

type WebkitDocument = Document & {
  webkitFullscreenEnabled?: boolean;
  webkitFullscreenElement?: Element | null;
  webkitExitFullscreen?: () => Promise<void> | void;
};

type WebkitElement = HTMLElement & {
  webkitRequestFullscreen?: () => Promise<void> | void;
};

function recorderSupports(win: Window, mime: string): boolean {
  const recorder = (win as unknown as { MediaRecorder?: typeof MediaRecorder })
    .MediaRecorder;
  if (typeof recorder === 'undefined') return false;
  try {
    return typeof recorder.isTypeSupported === 'function'
      ? recorder.isTypeSupported(mime)
      : false;
  } catch {
    return false;
  }
}

export function isIOSPlatform(nav: Navigator | undefined): boolean {
  if (!nav) return false;
  if (/iPhone|iPad|iPod/.test(nav.userAgent ?? '')) return true;
  // iPadOS 13+ requests the desktop site: "Macintosh" UA, but a Mac has no
  // multi-touch screen.
  return nav.platform === 'MacIntel' && (nav.maxTouchPoints ?? 0) > 1;
}

/**
 * Phones and tablets. The product is desktop-only (screen recording, fullscreen
 * proctoring and a long voice interview do not work on touch devices), so this
 * drives the "use a computer" screen. Viewport width is deliberately ignored:
 * a narrow desktop window must not be locked out.
 */
export function isMobileDevice(nav: Navigator | undefined): boolean {
  if (!nav) return false;
  if (isIOSPlatform(nav)) return true;
  // Android phones say "Mobile"; Android tablets only say "Android".
  return /Android|Mobile|Silk|Kindle|Windows Phone|IEMobile|Opera Mini/i.test(
    nav.userAgent ?? '',
  );
}

export function isElementFullscreenSupported(
  doc: Document | undefined = typeof document === 'undefined' ? undefined : document,
): boolean {
  if (!doc) return false;
  const d = doc as WebkitDocument;
  // The *Enabled flags are authoritative where they exist (iPhone reports
  // false even though some prefixed methods are present on <video>).
  if (typeof d.fullscreenEnabled === 'boolean' || typeof d.webkitFullscreenEnabled === 'boolean') {
    return d.fullscreenEnabled === true || d.webkitFullscreenEnabled === true;
  }
  const el = doc.documentElement as WebkitElement | null;
  return (
    !!el &&
    (typeof el.requestFullscreen === 'function' ||
      typeof el.webkitRequestFullscreen === 'function')
  );
}

export function detectBrowserCapabilities(
  win: Window | undefined = typeof window === 'undefined' ? undefined : window,
): BrowserCapabilities {
  if (!win) {
    return {
      mediaRecorder: false,
      recorderWebm: false,
      recorderMp4: false,
      getUserMedia: false,
      audioContext: false,
      webSocket: false,
      getDisplayMedia: false,
      elementFullscreen: false,
      isIOS: false,
    };
  }
  const nav = win.navigator;
  const devices = nav?.mediaDevices;
  const recorderWebm = recorderSupports(win, 'video/webm');
  const recorderMp4 = recorderSupports(win, 'video/mp4');
  const anyWin = win as unknown as Record<string, unknown>;
  return {
    mediaRecorder: recorderWebm || recorderMp4,
    recorderWebm,
    recorderMp4,
    getUserMedia: !!devices && typeof devices.getUserMedia === 'function',
    audioContext:
      typeof anyWin.AudioContext !== 'undefined' ||
      typeof anyWin.webkitAudioContext !== 'undefined',
    webSocket: typeof anyWin.WebSocket !== 'undefined',
    getDisplayMedia: !!devices && typeof devices.getDisplayMedia === 'function',
    elementFullscreen: isElementFullscreenSupported(win.document),
    isIOS: isIOSPlatform(nav),
  };
}

/** Capabilities that block the interview, given the campaign requirements. */
export function findCapabilityGaps(
  caps: BrowserCapabilities,
  { screenRequired }: CapabilityOptions,
): CapabilityGap[] {
  const gaps: CapabilityGap[] = [];
  if (!caps.mediaRecorder) gaps.push('media_recorder');
  if (!caps.getUserMedia) gaps.push('get_user_media');
  if (!caps.audioContext) gaps.push('audio_context');
  if (!caps.webSocket) gaps.push('web_socket');
  if (screenRequired && !caps.getDisplayMedia) gaps.push('screen_capture');
  return gaps;
}

/** Flags to record for HR when the session runs with reduced proctoring. */
export function captureFlagsFor(
  caps: BrowserCapabilities,
  { screenRequired }: CapabilityOptions,
): CaptureFlag[] {
  const flags: CaptureFlag[] = [];
  if (!caps.getDisplayMedia && !screenRequired) flags.push('screen_capture_unavailable');
  if (!caps.elementFullscreen) flags.push('fullscreen_unavailable');
  return flags;
}

// ── Fullscreen helpers (standard + webkit prefix) ───────────────────────────

/** Both names: Safari < 16.4 only fires the prefixed event. */
export const FULLSCREEN_CHANGE_EVENTS = ['fullscreenchange', 'webkitfullscreenchange'] as const;

export function getFullscreenElement(
  doc: Document | undefined = typeof document === 'undefined' ? undefined : document,
): Element | null {
  if (!doc) return null;
  const d = doc as WebkitDocument;
  return d.fullscreenElement ?? d.webkitFullscreenElement ?? null;
}

export async function requestElementFullscreen(
  el: HTMLElement | undefined = typeof document === 'undefined'
    ? undefined
    : document.documentElement,
): Promise<boolean> {
  if (!el) return false;
  const target = el as WebkitElement;
  try {
    if (typeof target.requestFullscreen === 'function') {
      await target.requestFullscreen({ navigationUI: 'hide' });
      return true;
    }
    if (typeof target.webkitRequestFullscreen === 'function') {
      await target.webkitRequestFullscreen();
      return true;
    }
  } catch {
    return false;
  }
  return false;
}

export function exitElementFullscreen(
  doc: Document | undefined = typeof document === 'undefined' ? undefined : document,
): void {
  if (!doc || !getFullscreenElement(doc)) return;
  const d = doc as WebkitDocument;
  try {
    const result =
      typeof d.exitFullscreen === 'function' ? d.exitFullscreen() : d.webkitExitFullscreen?.();
    void Promise.resolve(result).catch(() => undefined);
  } catch {
    // already left fullscreen
  }
}

// ── Campaign screen requirement, carried from the invite page ───────────────

const SCREEN_REQUIREMENT_KEY = (sessionId: string) => `talentlens:screen-required:${sessionId}`;

/**
 * The invite page knows the campaign (`screen_recording` = screen optional);
 * the room only knows the session id. Default is "required" — the safe side.
 */
export function rememberScreenRequirement(sessionId: string, required: boolean): void {
  try {
    sessionStorage.setItem(SCREEN_REQUIREMENT_KEY(sessionId), required ? '1' : '0');
  } catch {
    // storage blocked: the room falls back to "required"
  }
}

export function isScreenRequiredFor(sessionId: string | null | undefined): boolean {
  if (!sessionId) return true;
  try {
    return sessionStorage.getItem(SCREEN_REQUIREMENT_KEY(sessionId)) !== '0';
  } catch {
    return true;
  }
}
