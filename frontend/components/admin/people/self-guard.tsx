'use client';

import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '@/components/ui/tooltip';

/**
 * Wraps a control that is disabled on the signed-in admin's own row. A
 * disabled button swallows pointer events, so the tooltip hangs on a span.
 */
export function SelfGuard({ active, text, children }: { active: boolean; text: string; children: React.ReactNode }) {
  if (!active) return <>{children}</>;
  return (
    <TooltipProvider delayDuration={200}>
      <Tooltip>
        <TooltipTrigger asChild>
          <span tabIndex={0} title={text} data-self-guard="true" className="inline-flex">
            {children}
          </span>
        </TooltipTrigger>
        <TooltipContent>{text}</TooltipContent>
      </Tooltip>
    </TooltipProvider>
  );
}
