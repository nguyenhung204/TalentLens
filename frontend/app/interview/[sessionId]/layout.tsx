'use client';

import { useParams } from 'next/navigation';
import { InterviewLocaleProvider } from '@/components/interview-locale-provider';

/**
 * Pins every page under /interview/[sessionId] (room + complete) to the
 * HR-selected interview language — independent of the candidate's UI locale.
 */
export default function InterviewSessionLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  const { sessionId } = useParams<{ sessionId: string }>();

  if (!sessionId) return <>{children}</>;

  return (
    <InterviewLocaleProvider sessionId={sessionId}>
      {children}
    </InterviewLocaleProvider>
  );
}
