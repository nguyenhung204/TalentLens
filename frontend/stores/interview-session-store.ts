import { create } from 'zustand';
import type { SessionQuestion, SessionEvaluation, TranscriptEntry } from '@/types/session';

export interface InterviewSessionStore {
  // Connection
  /** `session_expired`: the auth refresh failed, so the socket cannot recover. */
  connectionStatus: 'idle' | 'connecting' | 'connected' | 'buffering' | 'checking_microphone' | 'disconnected' | 'reconnecting' | 'session_expired';

  // Session
  sessionId: string | null;
  phase: 'setup' | 'ready' | 'interview' | 'completed' | 'failed';
  /** Set when phase becomes failed (infrastructure / workflow abort). */
  failureReason: 'handshake' | 'timeout' | 'system' | null;

  // Audio flow
  flowState: 'READY' | 'WAIT';
  isRecording: boolean;
  isTTSPlaying: boolean;
  /** True after silence-gated commit until first TTS chunk / next question / fail. */
  isProcessing: boolean;
  /** True while final closing TTS handshake is in progress. */
  isConcluding: boolean;

  // Questions & Evaluation
  currentQuestion: SessionQuestion | null;
  questions: SessionQuestion[];
  evaluations: Map<string, SessionEvaluation>;
  currentQuestionIndex: number;
  totalQuestions: number | null;
  interviewPhase: string | null;

  // Transcription
  partialTranscript: string;
  transcriptHistory: TranscriptEntry[];

  // Actions
  setConnectionStatus: (status: InterviewSessionStore['connectionStatus']) => void;
  setFlowState: (state: 'READY' | 'WAIT') => void;
  addQuestion: (question: SessionQuestion) => void;
  addEvaluation: (questionId: string, evaluation: SessionEvaluation) => void;
  setPartialTranscript: (text: string) => void;
  addFinalTranscript: (text: string) => void;
  setRecording: (recording: boolean) => void;
  setTTSPlaying: (playing: boolean) => void;
  setProcessing: (processing: boolean) => void;
  setConcluding: (concluding: boolean) => void;
  completeSession: () => void;
  failSession: (reason?: 'handshake' | 'timeout' | 'system') => void;
  reset: () => void;
}

const initialState = {
  // Connection
  connectionStatus: 'idle' as const,

  // Session
  sessionId: null,
  phase: 'setup' as const,
  failureReason: null as InterviewSessionStore['failureReason'],

  // Audio flow
  flowState: 'WAIT' as const,
  isRecording: false,
  isTTSPlaying: false,
  isProcessing: false,
  isConcluding: false,

  // Questions & Evaluation
  currentQuestion: null,
  questions: [] as SessionQuestion[],
  evaluations: new Map<string, SessionEvaluation>(),
  currentQuestionIndex: 0,
  totalQuestions: null,
  interviewPhase: null,

  // Transcription
  partialTranscript: '',
  transcriptHistory: [] as TranscriptEntry[],
};

export const useInterviewSessionStore = create<InterviewSessionStore>((set) => ({
  ...initialState,

  setConnectionStatus: (status) => set({ connectionStatus: status }),

  setFlowState: (state) => set({ flowState: state }),

  addQuestion: (question) =>
    set((prev) => {
      // Server may replay the last question on rejoin — ignore duplicates.
      if (prev.questions.some((q) => q.questionId === question.questionId)) {
        return prev;
      }
      // Soft turns (greeting / encourage / clarify / redirect / acknowledge)
      // and the final closing goodbye must not advance the main question
      // counter — otherwise a replayed closing shows as "Question N", and a
      // redirect would split the next utterance onto a new interview_qa row.
      const isNonAdvancingTurn =
        question.topic === 'greeting' ||
        question.topic === 'encourage' ||
        question.topic === 'clarify' ||
        question.topic === 'redirect' ||
        question.topic === 'follow_up' ||
        question.topic === 'confirm' ||
        question.topic === 'acknowledge' ||
        // meta = interaction turn: a spoken "repeat the question" replay,
        // a "give me a moment" reply, a hearing check. Same question.
        question.topic === 'meta' ||
        question.topic === 'closing';
      return {
        questions: [...prev.questions, question],
        currentQuestion: question,
        currentQuestionIndex: isNonAdvancingTurn
          ? prev.currentQuestionIndex
          : prev.currentQuestionIndex + 1,
      };
    }),

  addEvaluation: (questionId, evaluation) =>
    set((prev) => {
      const next = new Map(prev.evaluations);
      next.set(questionId, evaluation);
      return { evaluations: next };
    }),

  setPartialTranscript: (text) => set({ partialTranscript: text }),

  addFinalTranscript: (text) =>
    set((prev) => ({
      partialTranscript: '',
      transcriptHistory: [
        ...prev.transcriptHistory,
        { text, timestamp: Date.now(), isFinal: true },
      ],
    })),

  setRecording: (recording) => set({ isRecording: recording }),

  setTTSPlaying: (playing) => set({ isTTSPlaying: playing }),

  setProcessing: (processing) => set({ isProcessing: processing }),

  setConcluding: (concluding) => set({ isConcluding: concluding }),

  completeSession: () =>
    set({ phase: 'completed', isConcluding: false, failureReason: null }),

  failSession: (reason = 'system') =>
    set({
      phase: 'failed',
      isConcluding: false,
      isProcessing: false,
      isTTSPlaying: false,
      failureReason: reason,
    }),

  reset: () => set({ ...initialState, evaluations: new Map<string, SessionEvaluation>() }),
}));
