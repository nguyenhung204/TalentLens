/**
 * Browser DSP settings tuned for speech recognition from laptop/headset mics.
 * `ideal` numeric constraints let browsers use their native capture rate when
 * 16 kHz mono is unavailable instead of rejecting microphone access.
 */
export const INTERVIEW_AUDIO_CONSTRAINTS: MediaTrackConstraints = {
  autoGainControl: true,
  noiseSuppression: true,
  echoCancellation: true,
  channelCount: { ideal: 1 },
  sampleRate: { ideal: 16_000 },
};

/**
 * Soft DSP profile: boolean processing flags only.
 * Used when ideal sampleRate/channelCount triggers OverconstrainedError.
 */
export const INTERVIEW_AUDIO_CONSTRAINTS_SOFT: MediaTrackConstraints = {
  autoGainControl: true,
  noiseSuppression: true,
  echoCancellation: true,
};

/**
 * Minimal DSP profile if AEC itself is rejected on older hardware.
 * Never drop AGC + noise suppression for interview capture.
 * Keep echoCancellation: true even in base profile — speaker-mic echo
 * causes Whisper hallucinations ('Hãy subscribe cho kênh La La School').
 */
export const INTERVIEW_AUDIO_CONSTRAINTS_BASE: MediaTrackConstraints = {
  autoGainControl: true,
  noiseSuppression: true,
  echoCancellation: true,
};

const CONSTRAINT_ATTEMPTS: readonly MediaTrackConstraints[] = [
  INTERVIEW_AUDIO_CONSTRAINTS,
  INTERVIEW_AUDIO_CONSTRAINTS_SOFT,
  INTERVIEW_AUDIO_CONSTRAINTS_BASE,
];

export interface AcquireInterviewMicrophoneOptions {
  /** Prefer a specific capture device when the user has multiple mics. */
  deviceId?: string;
}

/**
 * Merge a preferred deviceId into a DSP constraint profile.
 * Uses `exact` so the browser selects that device rather than the OS default.
 */
export function buildInterviewAudioConstraints(
  base: MediaTrackConstraints,
  options?: AcquireInterviewMicrophoneOptions,
): MediaTrackConstraints {
  const deviceId = options?.deviceId?.trim();
  if (!deviceId) return { ...base };
  return {
    ...base,
    deviceId: { exact: deviceId },
  };
}

export function isUnsupportedConstraintError(error: unknown): boolean {
  return (
    error instanceof DOMException &&
    (error.name === 'OverconstrainedError' ||
      error.name === 'ConstraintNotSatisfiedError')
  );
}

/**
 * Acquire a speech-processed microphone stream.
 * Permission/security failures are surfaced unchanged.
 * On unsupported constraints, retries softer DSP profiles — never bare `{ audio: true }`.
 */
export async function acquireInterviewMicrophone(
  options?: AcquireInterviewMicrophoneOptions,
): Promise<MediaStream> {
  let lastError: unknown;

  for (let i = 0; i < CONSTRAINT_ATTEMPTS.length; i++) {
    const audio = buildInterviewAudioConstraints(CONSTRAINT_ATTEMPTS[i], options);
    try {
      return await navigator.mediaDevices.getUserMedia({
        audio,
        video: false,
      });
    } catch (error) {
      lastError = error;
      if (!isUnsupportedConstraintError(error)) {
        // Preferred device may have vanished (NotFound) — fall through to
        // retry without exact deviceId below.
        if (
          options?.deviceId &&
          error instanceof DOMException &&
          (error.name === 'NotFoundError' || error.name === 'OverconstrainedError')
        ) {
          break;
        }
        throw error;
      }
      if (typeof console !== 'undefined' && i < CONSTRAINT_ATTEMPTS.length - 1) {
        console.info(
          '[interview] mic constraints unsupported; retrying softer DSP profile',
          { attempt: i + 1, name: (error as DOMException).name },
        );
      }
    }
  }

  // Preferred device vanished / overconstrained — retry without exact deviceId.
  if (options?.deviceId) {
    return acquireInterviewMicrophone();
  }

  throw lastError;
}
