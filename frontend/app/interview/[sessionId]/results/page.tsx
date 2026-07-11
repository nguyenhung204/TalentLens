import { redirect } from 'next/navigation';
import { ResultsContent } from './results-content';

interface ResultsPageProps {
  params: Promise<{ sessionId: string }>;
}

export default async function ResultsPage({ params }: ResultsPageProps) {
  const { sessionId } = await params;

  if (!sessionId || sessionId.trim() === '') {
    redirect('/interview/setup');
  }

  return <ResultsContent sessionId={sessionId} />;
}
