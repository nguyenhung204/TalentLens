'use client';

import { CaretDown } from '@phosphor-icons/react';
import type { FaqEntry } from '@/lib/json-ld';

/**
 * Native <details>/<summary> accordion — no JS state needed, keyboard and
 * screen-reader accessible by default, and printable. Content matches the
 * FAQPage JSON-LD emitted on the FAQ page so the visible copy and the
 * structured data never drift apart.
 */
export function FaqAccordion({ items }: { items: FaqEntry[] }) {
  return (
    <div className="divide-y divide-border-subtle">
      {items.map((item) => (
        <details key={item.question} className="group py-5">
          <summary className="flex cursor-pointer list-none items-center justify-between gap-4 text-[15px] font-medium text-foreground">
            {item.question}
            <CaretDown
              size={16}
              className="shrink-0 text-muted transition-transform duration-[var(--duration-fast)] group-open:rotate-180"
              aria-hidden="true"
            />
          </summary>
          <p className="mt-3 max-w-[70ch] text-[14px] leading-relaxed text-muted">
            {item.answer}
          </p>
        </details>
      ))}
    </div>
  );
}
