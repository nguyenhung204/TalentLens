"use client";

import { useEffect } from "react";
import { I18nProvider } from "@/lib/i18n";
import { ToastStack } from "../components/toast-stack";
import { useAuthStore } from "@/stores/auth-store";

/**
 * AuthProvider restores the user session on app mount by checking for
 * a valid stored token and rehydrating the auth state.
 * Requirement 4.4: On app load, restore authenticated session without re-login.
 */
function AuthProvider({ children }: { children: React.ReactNode }) {
  const restoreSession = useAuthStore((s) => s.restoreSession);

  useEffect(() => {
    restoreSession();
  }, [restoreSession]);

  return <>{children}</>;
}

export function Providers({ children }: { children: React.ReactNode }) {
  return (
    <I18nProvider>
      <AuthProvider>
        {children}
        <ToastStack />
      </AuthProvider>
    </I18nProvider>
  );
}
