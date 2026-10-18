/**
 * Watches the live mic track. iOS ends the track after ~30 s in the
 * background or on screen lock, and a Bluetooth/USB unplug ends it anywhere;
 * an ended track never comes back, so the recorder must re-acquire it.
 * `mute` is the OS taking the mic away temporarily (call, Siri, hardware
 * switch) — it can come back by itself (`unmute`).
 */
export interface MicTrackHandlers {
  onEnded: () => void;
  onMute: () => void;
  onUnmute: () => void;
}

export function watchMicTrack(
  track: MediaStreamTrack | undefined,
  handlers: MicTrackHandlers,
): () => void {
  if (!track || typeof track.addEventListener !== 'function') return () => undefined;
  const onEnded = () => handlers.onEnded();
  const onMute = () => handlers.onMute();
  const onUnmute = () => handlers.onUnmute();
  track.addEventListener('ended', onEnded);
  track.addEventListener('mute', onMute);
  track.addEventListener('unmute', onUnmute);
  return () => {
    track.removeEventListener('ended', onEnded);
    track.removeEventListener('mute', onMute);
    track.removeEventListener('unmute', onUnmute);
  };
}

export function isDocumentVisible(): boolean {
  return typeof document === 'undefined' || document.visibilityState !== 'hidden';
}
