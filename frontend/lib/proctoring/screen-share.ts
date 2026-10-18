/**
 * Screen-share checks shared by the invite device check and the room.
 */

export type DisplaySurfaceCheck = 'monitor' | 'unverified' | 'wrong_surface';

/**
 * `displaySurface` is 'monitor' for an entire screen. macOS Safari does not
 * report it at all: that is allowed (product decision #3) but must be flagged
 * `screen_surface_unverified` — never silently treated as a monitor.
 */
export function classifyDisplaySurface(track: MediaStreamTrack | undefined): DisplaySurfaceCheck {
  const surface = (track?.getSettings?.() as { displaySurface?: string } | undefined)
    ?.displaySurface;
  if (surface === undefined || surface === null || surface === '') return 'unverified';
  return surface === 'monitor' ? 'monitor' : 'wrong_surface';
}

export type ScreenShareTestError =
  | 'UNSUPPORTED'
  /** OS-level screen-recording permission missing (macOS System Settings). */
  | 'MAC_SCREEN_PERMISSION'
  | 'WRONG_SURFACE'
  | 'NOT_ALLOWED'
  | 'UNKNOWN';

export function isScreenShareSupported(): boolean {
  return (
    typeof navigator !== 'undefined' &&
    !!navigator.mediaDevices &&
    typeof navigator.mediaDevices.getDisplayMedia === 'function'
  );
}

function stopAll(stream: MediaStream): void {
  stream.getTracks().forEach((t) => t.stop());
}

/**
 * Device-check probe. Must be called directly from the click handler (Safari
 * requires a user gesture for getDisplayMedia). Detects the OS permission
 * case from the error/track state instead of sniffing a macOS user agent:
 * Chromium rejects with "Permission denied by system" and some browsers hand
 * back a track that is already ended.
 */
export async function testScreenShare(): Promise<ScreenShareTestError | null> {
  if (!isScreenShareSupported()) return 'UNSUPPORTED';
  try {
    const stream = await navigator.mediaDevices.getDisplayMedia({ video: true, audio: false });
    const track = stream.getVideoTracks()[0];
    if (!track || track.readyState !== 'live') {
      stopAll(stream);
      return 'MAC_SCREEN_PERMISSION';
    }
    const surface = classifyDisplaySurface(track);
    stopAll(stream);
    return surface === 'wrong_surface' ? 'WRONG_SURFACE' : null;
  } catch (e) {
    const err = e as DOMException;
    if (err?.name === 'NotAllowedError') {
      return /system/i.test(err.message ?? '') ? 'MAC_SCREEN_PERMISSION' : 'NOT_ALLOWED';
    }
    return 'UNKNOWN';
  }
}
