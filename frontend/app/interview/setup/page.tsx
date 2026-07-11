'use client';

import { Suspense } from 'react';
import { useSearchParams } from 'next/navigation';
import { SessionSetupForm } from "@/components/session-setup-form";

function SetupContent() {
  const searchParams = useSearchParams();
  const fromCv = searchParams.get('cv');
  const fromJd = searchParams.get('jd');

  return (
    <div className="flex min-h-[calc(100vh-3.5rem)] items-center justify-center px-4 py-12">
      <div className="w-full max-w-md">
        <div className="mb-6">
          <h1 className="text-lg font-semibold text-foreground">
            New Interview Session
          </h1>
          <p className="mt-1 text-sm text-muted">
            {fromCv
              ? 'Interview based on your CV analysis results.'
              : 'Configure your interview parameters to begin.'}
          </p>
        </div>
        <SessionSetupForm preselectedCvId={fromCv || undefined} preselectedJdId={fromJd || undefined} />
      </div>
    </div>
  );
}

export default function SetupPage() {
  return (
    <Suspense fallback={<div className="flex min-h-[calc(100vh-3.5rem)] items-center justify-center"><span className="text-muted text-sm">Loading...</span></div>}>
      <SetupContent />
    </Suspense>
  );
}
