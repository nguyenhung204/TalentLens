import { redirect } from 'next/navigation';
import { InterviewRoomShell } from '@/components/interview-room-shell';

interface InterviewRoomPageProps {
  params: Promise<{ sessionId: string }>;
}

export default async function InterviewRoomPage({ params }: InterviewRoomPageProps) {
  const { sessionId } = await params;

  // Validate sessionId exists
  if (!sessionId || sessionId.trim() === '') {
    redirect('/interview/setup');
  }

  return <InterviewRoomShell sessionId={sessionId} />;
}
