import type { ReactNode } from 'react';
import { Container, SectionLabel } from './container';

export interface ProcessStep {
  index: number;
  title: string;
  description: string;
  icon: ReactNode;
}

/**
 * ProcessFlow — the "how it works" narrative section.
 *
 * Design intent:
 * - A numbered vertical sequence on mobile; a horizontal connected timeline
 *   on desktop. The step number uses the editorial figure style (mono,
 *   tabular, large) so it reads as a genuine structural element, not a
 *   decorative badge.
 * - Connecting lines between steps are rendered as thin hairlines — the
 *   Swiss grid principle of making structure visible without ornamentation.
 * - Each step is deliberately spare: number + title + one sentence. No
 *   sub-bullets, no nested lists. The editorial discipline of restraint.
 */
export function ProcessFlow({
  eyebrow,
  title,
  steps,
}: {
  eyebrow?: string;
  title: string;
  steps: ProcessStep[];
}) {
  return (
    <Container>
      {/* Header */}
      <div className="max-w-xl">
        {eyebrow && <SectionLabel className="mb-4">{eyebrow}</SectionLabel>}
        <h2 className="text-[1.875rem] font-semibold tracking-tight text-foreground sm:text-[2.25rem] leading-[1.15]">
          {title}
        </h2>
      </div>

      {/* Steps */}
      <div className="mt-14 grid grid-cols-1 gap-0 sm:grid-cols-2 lg:grid-cols-4">
        {steps.map((step, i) => (
          <div key={step.index} className="group relative flex flex-col">

            {/* Connector line — renders between steps, not after the last */}
            {i < steps.length - 1 && (
              <div
                aria-hidden="true"
                className="absolute top-[1.625rem] left-[calc(50%+1.5rem)] right-0 hidden h-px bg-border lg:block"
              />
            )}

            <div className="relative flex flex-col gap-5 border-t border-border pt-7 pr-8 pb-8">
              {/* Step index — large editorial figure */}
              <div className="flex items-center gap-4">
                <span className="text-figure text-[2rem] font-semibold leading-none text-accent/30 tabular-nums">
                  {String(step.index).padStart(2, '0')}
                </span>
                <div className="text-accent [&>svg]:h-5 [&>svg]:w-5">
                  {step.icon}
                </div>
              </div>

              <div>
                <h3 className="text-[15px] font-semibold text-foreground">
                  {step.title}
                </h3>
                <p className="mt-2 text-[13px] leading-[1.65] text-muted">
                  {step.description}
                </p>
              </div>
            </div>

          </div>
        ))}
      </div>
    </Container>
  );
}
