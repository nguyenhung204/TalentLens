'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { getSessionResults } from '@/lib/api-client';
import { ScoreChart } from '@/components/score-chart';
import { QABreakdown } from '@/components/qa-breakdown';
import type { SessionResults } from '@/types/results';

interface ResultsContentProps {
  sessionId: string;
}

export function ResultsContent({ sessionId }: ResultsContentProps) {
  const [results, setResults] = useState<SessionResults | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let cancelled = false;

    async function fetchResults() {
      try {
        const data = await getSessionResults(sessionId);
        if (!cancelled) {
          setResults(data);
        }
      } catch (err) {
        if (!cancelled) {
          setError(
            err instanceof Error ? err.message : 'Failed to load results'
          );
        }
      } finally {
        if (!cancelled) {
          setLoading(false);
        }
      }
    }

    fetchResults();
    return () => {
      cancelled = true;
    };
  }, [sessionId]);

  if (loading) {
    return (
      <main className="flex min-h-screen items-center justify-center px-4 py-12">
        <div className="text-center">
          <div className="mx-auto mb-4 h-8 w-8 animate-spin rounded-full border-2 border-accent border-t-transparent" />
          <p className="text-sm text-foreground/60">Loading results...</p>
        </div>
      </main>
    );
  }

  if (error) {
    return (
      <main className="flex min-h-screen items-center justify-center px-4 py-12">
        <div className="w-full max-w-md text-center">
          <p className="mb-4 text-sm text-red-400">{error}</p>
          <Link
            href="/interview/setup"
            className="inline-block rounded-lg bg-accent px-5 py-2.5 text-sm font-medium text-white transition-colors hover:bg-accent/90"
          >
            Start a New Interview
          </Link>
        </div>
      </main>
    );
  }

  if (!results) {
    return null;
  }

  const durationMinutes = Math.floor(results.durationSeconds / 60);
  const durationRemainder = results.durationSeconds % 60;

  return (
    <main className="min-h-screen px-4 py-12">
      <div className="mx-auto max-w-3xl">
        {/* Header */}
        <div className="mb-10 text-center">
          <h1 className="text-3xl font-bold text-foreground">
            Interview Complete
          </h1>
          <p className="mt-2 text-sm text-foreground/60">
            Session duration: {durationMinutes}m {durationRemainder}s
          </p>
        </div>

        {/* Overall Score */}
        <section className="mb-10 flex justify-center" aria-label="Overall score">
          <ScoreChart overallScore={results.overallScore} />
        </section>

        {/* Per-question Breakdown */}
        <section aria-label="Question breakdown">
          <h2 className="mb-4 text-lg font-semibold text-foreground">
            Question Breakdown
          </h2>
          <QABreakdown results={results.scores} />
        </section>

        {/* CTA to start new interview */}
        <div className="mt-10 text-center">
          <Link
            href="/interview/setup"
            className="inline-block rounded-lg bg-accent px-6 py-3 text-sm font-medium text-white transition-colors hover:bg-accent/90"
          >
            Start a New Interview
          </Link>
        </div>
      </div>
    </main>
  );
}
