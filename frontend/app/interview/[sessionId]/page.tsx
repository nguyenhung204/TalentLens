import { redirect } from 'next/navigation';
import { InterviewRoomShell } from '@/components/interview-room-shell';

interface InterviewRoomPageProps {
  params: Promise<{ sessionId: string }>;
}

export default async function InterviewRoomPage({ params }: InterviewRoomPageProps) {
  const { sessionId } = await params;

  // Validate sessionId exists
  if (!sessionId || sessionId.trim() === '') {
    redirect('/');
  }

  // key: a different session must remount the room so no per-session ref,
  // timer or media handle from the previous one survives client navigation.
  return <InterviewRoomShell key={sessionId} sessionId={sessionId} />;
}
