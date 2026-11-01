import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  captureFlagsFor,
  detectBrowserCapabilities,
  findCapabilityGaps,
  getFullscreenElement,
  isIOSPlatform,
  isMobileDevice,
  isScreenRequiredFor,
  rememberScreenRequirement,
  requestElementFullscreen,
} from '@/lib/browser-capabilities';

interface FakeEnv {
  ua: string;
  platform?: string;
  maxTouchPoints?: number;
  recorder?: string[] | null;
  displayMedia?: boolean;
  fullscreenEnabled?: boolean;
  webkitFullscreenEnabled?: boolean;
}

function fakeWindow(env: FakeEnv): Window {
  const supported = new Set(env.recorder ?? []);
  const doc: Record<string, unknown> = { documentElement: {} };
  if (env.fullscreenEnabled !== undefined) doc.fullscreenEnabled = env.fullscreenEnabled;
  if (env.webkitFullscreenEnabled !== undefined) {
    doc.webkitFullscreenEnabled = env.webkitFullscreenEnabled;
  }
  const mediaDevices: Record<string, unknown> = { getUserMedia: () => undefined };
  if (env.displayMedia) mediaDevices.getDisplayMedia = () => undefined;
  return {
    navigator: {
      userAgent: env.ua,
      platform: env.platform ?? '',
      maxTouchPoints: env.maxTouchPoints ?? 0,
      mediaDevices,
    },
    document: doc,
    AudioContext: function AudioContext() {},
    WebSocket: function WebSocket() {},
    ...(env.recorder === null
      ? {}
      : { MediaRecorder: { isTypeSupported: (m: string) => supported.has(m) } }),
  } as unknown as Window;
}

const CHROME = fakeWindow({
  ua: 'Mozilla/5.0 (Windows NT 10.0) Chrome/130',
  platform: 'Win32',
  recorder: ['video/webm'],
  displayMedia: true,
  fullscreenEnabled: true,
});
const SAFARI_MAC_17 = fakeWindow({
  ua: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 14_0) Version/17.0 Safari/605.1.15',
  platform: 'MacIntel',
  recorder: ['video/mp4'],
  displayMedia: true,
  fullscreenEnabled: true,
});
const IPHONE = fakeWindow({
  ua: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) Version/17.0 Mobile Safari',
  platform: 'iPhone',
  maxTouchPoints: 5,
  recorder: ['video/mp4'],
  displayMedia: false,
  fullscreenEnabled: false,
  webkitFullscreenEnabled: false,
});
const IPAD = fakeWindow({
  ua: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) Version/17.0 Safari/605.1.15',
  platform: 'MacIntel',
  maxTouchPoints: 5,
  recorder: ['video/mp4'],
  displayMedia: false,
  webkitFullscreenEnabled: true,
});

describe('detectBrowserCapabilities', () => {
  it('Chrome desktop: everything, not iOS', () => {
    const caps = detectBrowserCapabilities(CHROME);
    expect(caps).toMatchObject({
      mediaRecorder: true,
      recorderWebm: true,
      recorderMp4: false,
      getDisplayMedia: true,
      elementFullscreen: true,
      isIOS: false,
    });
    expect(findCapabilityGaps(caps, { screenRequired: true })).toEqual([]);
    expect(captureFlagsFor(caps, { screenRequired: true })).toEqual([]);
  });

  it('macOS Safari 17: mp4-only recorder still counts, a Mac is not iOS', () => {
    const caps = detectBrowserCapabilities(SAFARI_MAC_17);
    expect(caps.mediaRecorder).toBe(true);
    expect(caps.recorderMp4).toBe(true);
    expect(caps.recorderWebm).toBe(false);
    expect(caps.isIOS).toBe(false);
    expect(findCapabilityGaps(caps, { screenRequired: true })).toEqual([]);
  });

  it('iPhone: no screen share, no fullscreen', () => {
    const caps = detectBrowserCapabilities(IPHONE);
    expect(caps.isIOS).toBe(true);
    expect(caps.getDisplayMedia).toBe(false);
    expect(caps.elementFullscreen).toBe(false);
    // Campaign requires the screen → blocked (decision #2).
    expect(findCapabilityGaps(caps, { screenRequired: true })).toEqual(['screen_capture']);
    // Screen optional → allowed, flagged for HR.
    expect(findCapabilityGaps(caps, { screenRequired: false })).toEqual([]);
    expect(captureFlagsFor(caps, { screenRequired: false })).toEqual([
      'screen_capture_unavailable',
      'fullscreen_unavailable',
    ]);
  });

  it('iPadOS (desktop UA + touch) is iOS and has webkit fullscreen', () => {
    const caps = detectBrowserCapabilities(IPAD);
    expect(caps.isIOS).toBe(true);
    expect(caps.elementFullscreen).toBe(true);
  });

  it('no MediaRecorder → media_recorder gap', () => {
    const win = fakeWindow({ ua: 'x', recorder: null, displayMedia: true, fullscreenEnabled: true });
    expect(findCapabilityGaps(detectBrowserCapabilities(win), { screenRequired: true })).toEqual([
      'media_recorder',
    ]);
  });

  it('isIOSPlatform does not treat a desktop Mac as an iPad', () => {
    expect(
      isIOSPlatform({ userAgent: 'Macintosh', platform: 'MacIntel', maxTouchPoints: 0 } as Navigator),
    ).toBe(false);
  });
});

describe('isMobileDevice', () => {
  const nav = (userAgent: string, platform = '', maxTouchPoints = 0) =>
    ({ userAgent, platform, maxTouchPoints }) as Navigator;

  it('blocks phones and tablets', () => {
    expect(isMobileDevice(nav('Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X)'))).toBe(true);
    expect(isMobileDevice(nav('Mozilla/5.0 (Linux; Android 14; Pixel 8) Mobile Safari'))).toBe(true);
    // Android tablet: "Android" without "Mobile".
    expect(isMobileDevice(nav('Mozilla/5.0 (Linux; Android 13; SM-X700) Chrome/120'))).toBe(true);
    // iPadOS asks for the desktop site but has multi-touch.
    expect(isMobileDevice(nav('Macintosh', 'MacIntel', 5))).toBe(true);
  });

  it('lets desktops through, including narrow windows and touch laptops', () => {
    expect(isMobileDevice(nav('Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/120', 'Win32', 10))).toBe(false);
    expect(isMobileDevice(nav('Macintosh', 'MacIntel', 0))).toBe(false);
    expect(isMobileDevice(undefined)).toBe(false);
  });
});

describe('fullscreen helpers', () => {
  it('reads the webkit-prefixed fullscreen element', () => {
    const el = {} as Element;
    expect(getFullscreenElement({ webkitFullscreenElement: el } as unknown as Document)).toBe(el);
    expect(getFullscreenElement({} as Document)).toBeNull();
  });

  it('falls back to webkitRequestFullscreen', async () => {
    const webkitRequestFullscreen = vi.fn(async () => undefined);
    await expect(
      requestElementFullscreen({ webkitRequestFullscreen } as unknown as HTMLElement),
    ).resolves.toBe(true);
    expect(webkitRequestFullscreen).toHaveBeenCalled();
  });

  it('returns false when the request is refused', async () => {
    const requestFullscreen = vi.fn(async () => {
      throw new Error('denied');
    });
    await expect(
      requestElementFullscreen({ requestFullscreen } as unknown as HTMLElement),
    ).resolves.toBe(false);
  });
});

describe('screen requirement cache', () => {
  afterEach(() => sessionStorage.clear());

  it('defaults to required and remembers the campaign choice per session', () => {
    expect(isScreenRequiredFor('s-1')).toBe(true);
    rememberScreenRequirement('s-1', false);
    expect(isScreenRequiredFor('s-1')).toBe(false);
    expect(isScreenRequiredFor('s-2')).toBe(true);
    expect(isScreenRequiredFor(null)).toBe(true);
  });
});
