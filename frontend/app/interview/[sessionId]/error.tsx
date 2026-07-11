"use client";

import { useEffect } from "react";
import Link from "next/link";
import { ArrowClockwise, ArrowCounterClockwise, WarningCircle } from "@phosphor-icons/react";

export default function SessionErrorBoundary({
  error,
  reset,
}: {
  error: Error;
  reset: () => void;
}) {
  useEffect(() => {
    console.error("[SessionErrorBoundary]", {
      message: error.message,
      stack: error.stack,
      context: "interview-session",
      timestamp: new Date().toISOString(),
    });
  }, [error]);

  return (
    <div className="flex min-h-screen items-center justify-center bg-background px-4">
      <div className="flex max-w-md flex-col items-center gap-4 text-center">
        <WarningCircle size={48} weight="fill" className="text-red-500" />
        <h1 className="text-xl font-semibold text-foreground">
          Interview session error
        </h1>
        <p className="text-sm text-foreground/60">
          An error occurred during the interview session. You can retry or start
          a new interview.
        </p>
        <div className="mt-2 flex items-center gap-3">
          <button
            onClick={reset}
            className="inline-flex items-center gap-2 rounded-lg bg-accent px-4 py-2 text-sm font-medium text-white transition-colors hover:bg-accent/80 focus:outline-none focus:ring-2 focus:ring-accent/50"
          >
            <ArrowClockwise size={16} weight="bold" />
            Retry
          </button>
          <Link
            href="/interview/setup"
            className="inline-flex items-center gap-2 rounded-lg border border-foreground/20 px-4 py-2 text-sm font-medium text-foreground transition-colors hover:bg-foreground/5 focus:outline-none focus:ring-2 focus:ring-accent/50"
          >
            <ArrowCounterClockwise size={16} weight="bold" />
            Start Over
          </Link>
        </div>
      </div>
    </div>
  );
}
