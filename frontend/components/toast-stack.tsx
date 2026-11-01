"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { CheckCircle, Info, Warning, XCircle, X } from "@phosphor-icons/react";
import { useI18n } from "@/lib/i18n";

export type ToastType = "info" | "warning" | "success" | "error";

export interface ToastEvent {
  message: React.ReactNode;
  type: ToastType;
  duration?: number;
}

interface ToastItem {
  id: string;
  message: React.ReactNode;
  type: ToastType;
  duration: number;
}

declare global {
  interface WindowEventMap {
    "interview:toast": CustomEvent<ToastEvent>;
  }
}

const MAX_VISIBLE = 5;
const DEFAULT_DURATION = 5000;

const TOAST_STYLES: Record<ToastType, { bg: string; border: string; icon: string }> = {
  info: { bg: "bg-surface", border: "border-border", icon: "text-accent" },
  warning: { bg: "bg-surface", border: "border-warning/30", icon: "text-warning" },
  success: { bg: "bg-surface", border: "border-success/30", icon: "text-success" },
  error: { bg: "bg-surface", border: "border-destructive/30", icon: "text-destructive" },
};

const TOAST_ICONS: Record<ToastType, typeof Info> = {
  info: Info,
  warning: Warning,
  success: CheckCircle,
  error: XCircle,
};

export function ToastStack() {
  const { t: tr } = useI18n();
  const [toasts, setToasts] = useState<ToastItem[]>([]);
  const timersRef = useRef<Map<string, ReturnType<typeof setTimeout>>>(new Map());

  const removeToast = useCallback((id: string) => {
    setToasts((prev) => prev.filter((t) => t.id !== id));
    const timer = timersRef.current.get(id);
    if (timer) { clearTimeout(timer); timersRef.current.delete(id); }
  }, []);

  const addToast = useCallback((event: CustomEvent<ToastEvent>) => {
    const { message, type, duration = DEFAULT_DURATION } = event.detail;
    const id = `${Date.now()}-${Math.random().toString(36).slice(2, 9)}`;

    setToasts((prev) => {
      const next = [...prev, { id, message, type, duration }];
      if (next.length > MAX_VISIBLE) {
        const removed = next.splice(0, next.length - MAX_VISIBLE);
        removed.forEach((r) => { const t = timersRef.current.get(r.id); if (t) { clearTimeout(t); timersRef.current.delete(r.id); } });
      }
      return next;
    });

    const timer = setTimeout(() => removeToast(id), duration);
    timersRef.current.set(id, timer);
  }, [removeToast]);

  useEffect(() => {
    window.addEventListener("interview:toast", addToast);
    const timers = timersRef.current;
    return () => { window.removeEventListener("interview:toast", addToast); timers.forEach((t) => clearTimeout(t)); timers.clear(); };
  }, [addToast]);

  if (toasts.length === 0) return null;

  return (
    <div aria-live="polite" aria-label={tr('a11y.notifications')} className="fixed top-4 right-4 z-50 flex flex-col gap-2">
      {toasts.map((toast) => {
        const styles = TOAST_STYLES[toast.type];
        const Icon = TOAST_ICONS[toast.type];
        return (
          <div key={toast.id} role="alert" className={`flex items-start gap-2.5 rounded-md border px-3.5 py-3 shadow-sm ${styles.bg} ${styles.border} max-w-sm`}>
            <Icon size={18} weight="fill" className={`mt-0.5 shrink-0 ${styles.icon}`} />
            <div className="flex-1 text-sm text-foreground">{toast.message}</div>
            <button onClick={() => removeToast(toast.id)} className="shrink-0 rounded p-0.5 text-muted transition-colors hover:text-foreground" aria-label={tr('a11y.dismiss')}>
              <X size={14} weight="bold" />
            </button>
          </div>
        );
      })}
    </div>
  );
}

export function showToast(message: React.ReactNode, type: ToastType, duration?: number) {
  if (typeof window === "undefined") return;
  window.dispatchEvent(new CustomEvent("interview:toast", { detail: { message, type, duration } }));
}
