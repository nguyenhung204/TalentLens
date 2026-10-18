/**
 * WebKit Audio Session API (Safari 16.4+/iOS 16.4+). `play-and-record` keeps
 * TTS on the loudspeaker (not the earpiece) while the mic is open and lets
 * playback ignore the silent switch. Other engines lack it — no-op there.
 */
type AudioSessionType = 'auto' | 'playback' | 'transient' | 'transient-solo' | 'ambient' | 'play-and-record';

interface NavigatorWithAudioSession {
  audioSession?: { type: AudioSessionType };
}

export function hasAudioSessionApi(): boolean {
  if (typeof navigator === 'undefined') return false;
  return Boolean((navigator as NavigatorWithAudioSession).audioSession);
}

/** Idempotent; returns whether the session type is now play-and-record. */
export function configurePlayAndRecordSession(): boolean {
  if (typeof navigator === 'undefined') return false;
  const session = (navigator as NavigatorWithAudioSession).audioSession;
  if (!session) return false;
  if (session.type === 'play-and-record') return true;
  try {
    session.type = 'play-and-record';
    return session.type === 'play-and-record';
  } catch (error) {
    console.warn('[audio-session] cannot set play-and-record', error);
    return false;
  }
}
