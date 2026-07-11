'use client';

import { useInterviewSession } from '@/hooks/use-interview-session';
import { useInterviewSessionStore } from '@/stores/interview-session-store';
import { getToken } from '@/lib/api-client';
import { AudioControls } from './audio-controls';
import { ConnectionStatus } from './connection-status';
import { SessionProgress } from './session-progress';
import { QuestionDisplay } from './question-display';
import { TranscriptPanel } from './transcript-panel';
import { EvaluationPanel } from './evaluation-panel';

interface InterviewRoomShellProps {
  sessionId: string;
}

/**
 * Interview room orchestrator — composes child components
 * following Single Responsibility. Each panel handles its own
 * presentation logic; this shell only wires data + layout.
 */
export function InterviewRoomShell({ sessionId }: InterviewRoomShellProps) {
  const token = getToken() ?? '';

  const { isRecording, permissionDenied, audioLevel, isPlaying, startRecording, stopRecording } =
    useInterviewSession({ token, sessionId });

  const connectionStatus = useInterviewSessionStore((s) => s.connectionStatus);
  const phase = useInterviewSessionStore((s) => s.phase);
  const questions = useInterviewSessionStore((s) => s.questions);
  const currentQuestion = useInterviewSessionStore((s) => s.currentQuestion);
  const currentQuestionIndex = useInterviewSessionStore((s) => s.currentQuestionIndex);
  const totalQuestions = useInterviewSessionStore((s) => s.totalQuestions);
  const partialTranscript = useInterviewSessionStore((s) => s.partialTranscript);
  const transcriptHistory = useInterviewSessionStore((s) => s.transcriptHistory);
  const evaluations = useInterviewSessionStore((s) => s.evaluations);
  const interviewPhase = useInterviewSessionStore((s) => s.interviewPhase);

  return (
    <div className="flex h-[calc(100vh-3.5rem)] flex-col overflow-hidden">
      {/* Status bar */}
      <div className="flex shrink-0 items-center justify-between border-b border-foreground/8 bg-foreground/[0.02] px-6 py-3">
        <SessionProgress
          currentQuestionIndex={currentQuestionIndex}
          totalQuestions={totalQuestions}
          interviewPhase={interviewPhase}
          isCompleted={phase === 'completed'}
        />
        <ConnectionStatus status={connectionStatus} />
      </div>

      {/* Split-panel layout */}
      <div className="grid flex-1 grid-cols-1 overflow-hidden md:grid-cols-2">
        {/* Left: Questions + Evaluations */}
        <article className="flex flex-col gap-6 overflow-y-auto border-r border-foreground/8 p-6">
          <QuestionDisplay
            currentQuestion={currentQuestion}
            questions={questions}
            isTTSPlaying={isPlaying}
          />
          <EvaluationPanel evaluations={evaluations} questions={questions} />
        </article>

        {/* Right: Transcript + Audio controls */}
        <article className="flex flex-col overflow-hidden p-6">
          <div className="flex-1 overflow-y-auto">
            <TranscriptPanel
              transcriptHistory={transcriptHistory}
              partialTranscript={partialTranscript}
            />
          </div>

          <section
            aria-label="Audio controls"
            className="shrink-0 border-t border-foreground/8 pt-4 mt-4"
          >
            <AudioControls
              isRecording={isRecording}
              audioLevel={audioLevel}
              permissionDenied={permissionDenied}
              onStartRecording={startRecording}
              onStopRecording={stopRecording}
            />
          </section>
        </article>
      </div>
    </div>
  );
}
