"use client";

import { I18nProvider } from "@/lib/i18n";
import { ToastStack } from "../components/toast-stack";
import { QueryProvider } from "../components/query-provider";

export function Providers({ children }: { children: React.ReactNode }) {
  return (
    <I18nProvider>
      <QueryProvider>
        {children}
        <ToastStack />
      </QueryProvider>
    </I18nProvider>
  );
}
