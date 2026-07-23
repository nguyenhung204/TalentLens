/**
 * Turn state machine for the live interview.
 *
 * The runtime loop tracks several independent booleans (isTTSPlaying,
 * isProcessing, isRecording, flowState). This module collapses them into a
 * single, explicit turn phase so the UI and tests have one source of truth for
 * "what is happening right now" instead of re-deriving it ad hoc.
 */

export type TurnPhase =
  | 'idle'
  | 'greeting'
  | 'ai_speaking'
  | 'thinking'
  | 'listening';

export interface TurnStateInput {
  /** Room is live (candidate has started, media + fullscreen granted). */
  active: boolean;
  /** TTS audio is currently playing. */
  ttsPlaying: boolean;
  /** Answer submitted; waiting for the next AI turn. */
  processing: boolean;
  /** Mic is capturing. */
  recording: boolean;
  /** Current turn is the greeting (before "I'm ready"). */
  greeting: boolean;
}

/**
 * Derive the current turn phase. Order matters: speaking beats thinking beats
 * listening, mirroring the half-duplex nature of the conversation.
 */
export function deriveTurnPhase(input: TurnStateInput): TurnPhase {
  if (input.ttsPlaying) return 'ai_speaking';
  if (input.processing) return 'thinking';
  if (input.greeting) return 'greeting';
  if (input.active && input.recording) return 'listening';
  return 'idle';
}

/** Presentation state consumed by the AI orb component. */
export type AiOrbState = 'idle' | 'listening' | 'thinking' | 'speaking' | 'processing';

/** Map a turn phase to the orb's visual state. */
export function orbStateForPhase(phase: TurnPhase): AiOrbState {
  switch (phase) {
    case 'ai_speaking':
      return 'speaking';
    case 'thinking':
      return 'thinking';
    case 'listening':
      return 'listening';
    case 'greeting':
      // Greeting audio playing is already 'ai_speaking'; a settled greeting
      // (waiting for "I'm ready") shows the calm idle orb.
      return 'idle';
    default:
      return 'idle';
  }
}

/** Half-duplex gate: candidate mic audio may only be forwarded while listening. */
export function shouldForwardMic(input: TurnStateInput): boolean {
  return !input.ttsPlaying && !input.processing;
}
