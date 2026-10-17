"use client";

import { useEffect } from "react";
import "./globals.css";

/**
 * Last-resort boundary for errors thrown by the root layout itself (where
 * app/error.tsx cannot render). It replaces the whole document, so there are
 * no providers here — no i18n context — and the copy is static and bilingual.
 */
export default function GlobalError({
  error,
  unstable_retry,
}: {
  error: Error & { digest?: string };
  unstable_retry: () => void;
}) {
  useEffect(() => {
    console.error("[GlobalError]", {
      message: error.message,
      digest: error.digest,
      timestamp: new Date().toISOString(),
    });
  }, [error]);

  return (
    <html lang="en">
      <body className="flex min-h-screen items-center justify-center bg-background px-4 font-sans text-foreground antialiased">
        <title>TalentLens</title>
        <main className="flex max-w-md flex-col items-center gap-4 text-center">
          <h1 className="text-xl font-semibold">
            Something went wrong
            <span className="mt-1 block text-base font-normal text-foreground/70" lang="vi">
              Đã xảy ra lỗi
            </span>
          </h1>
          <p className="text-sm text-foreground/60">
            The page could not be loaded. Please try again.
            <span className="mt-1 block" lang="vi">
              Không thể tải trang. Vui lòng thử lại.
            </span>
          </p>
          <button
            type="button"
            onClick={() => unstable_retry()}
            className="mt-2 rounded-lg bg-accent px-4 py-2 text-sm font-medium text-white transition-colors hover:bg-accent/80 focus:outline-none focus:ring-2 focus:ring-accent/50"
          >
            Try again · Thử lại
          </button>
        </main>
      </body>
    </html>
  );
}
