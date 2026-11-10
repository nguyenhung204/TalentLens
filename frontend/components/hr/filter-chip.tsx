'use client';

import type { ReactNode } from 'react';

/** Toggle chip used by every HR list filter row. */
export function FilterChip({
  active,
  onClick,
  children,
}: {
  active: boolean;
  onClick: () => void;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      aria-pressed={active}
      onClick={onClick}
      className={`rounded-full border px-3 py-1 text-[12px] font-medium transition-colors ${
        active ? 'border-accent bg-accent text-white' : 'border-border text-muted hover:text-foreground'
      }`}
    >
      {children}
    </button>
  );
}
