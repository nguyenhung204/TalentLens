"use client";

import { useEffect } from "react";
import { ArrowClockwise, WarningCircle } from "@phosphor-icons/react";

export default function SetupErrorBoundary({
  error,
  reset,
}: {
  error: Error;
  reset: () => void;
}) {
  useEffect(() => {
    console.error("[SetupErrorBoundary]", {
      message: error.message,
      stack: error.stack,
      context: "session-setup",
      timestamp: new Date().toISOString(),
    });
  }, [error]);

  return (
    <div className="flex min-h-screen items-center justify-center bg-background px-4">
      <div className="flex max-w-md flex-col items-center gap-4 text-center">
        <WarningCircle size={48} weight="fill" className="text-yellow-500" />
        <h1 className="text-xl font-semibold text-foreground">
          Failed to set up session
        </h1>
        <p className="text-sm text-foreground/60">
          We couldn&apos;t load the session setup. This may be a temporary
          issue — please try again.
        </p>
        <button
          onClick={reset}
          className="mt-2 inline-flex items-center gap-2 rounded-lg bg-accent px-4 py-2 text-sm font-medium text-white transition-colors hover:bg-accent/80 focus:outline-none focus:ring-2 focus:ring-accent/50"
        >
          <ArrowClockwise size={16} weight="bold" />
          Retry
        </button>
      </div>
    </div>
  );
}
