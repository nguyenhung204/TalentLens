"use client";

import { useEffect } from "react";
import Link from "next/link";
import { ArrowClockwise, ArrowLeft, WarningCircle } from "@phosphor-icons/react";
import { useI18n } from "@/lib/i18n";

export default function SessionErrorBoundary({
  error,
  reset,
}: {
  error: Error;
  reset: () => void;
}) {
  const { t } = useI18n();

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
        <WarningCircle size={48} weight="fill" className="text-red-500" aria-hidden="true" />
        <h1 className="text-xl font-semibold text-foreground">
          {t("interviewError.title")}
        </h1>
        <p role="alert" className="text-sm text-foreground/60">
          {t("interviewError.bodySession")}
        </p>
        <p className="text-xs text-foreground/60">{t("interviewError.contact")}</p>
        <div className="mt-2 flex items-center gap-3">
          <button
            onClick={reset}
            className="inline-flex items-center gap-2 rounded-lg bg-accent px-4 py-2 text-sm font-medium text-white transition-colors hover:bg-accent/80 focus:outline-none focus:ring-2 focus:ring-accent/50"
          >
            <ArrowClockwise size={16} weight="bold" aria-hidden="true" />
            {t("common.retry")}
          </button>
          <Link
            href="/candidate"
            className="inline-flex items-center gap-2 rounded-lg border border-foreground/20 px-4 py-2 text-sm font-medium text-foreground transition-colors hover:bg-foreground/5 focus:outline-none focus:ring-2 focus:ring-accent/50"
          >
            <ArrowLeft size={16} weight="bold" aria-hidden="true" />
            {t("interviewError.toDashboard")}
          </Link>
        </div>
      </div>
    </div>
  );
}
