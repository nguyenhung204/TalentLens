'use client';

import { useI18n } from '@/lib/i18n';
import { Button } from '@/components/ui/button';

/**
 * Floating action dock shared by every wizard step. Pinned to a fixed
 * screen position (not `sticky`, which only "catches" once scrolled
 * content pushes it there — on short steps it never does, so it renders
 * mid-page instead). Fixed positioning keeps it glued to the same spot on
 * every step regardless of how much content is above it, at a fixed width
 * so it never balloons or shrinks to a blob depending on children count.
 */
export function StickyFooterBar({
  status,
  children,
}: {
  /** Optional contextual text on the left (e.g. selected-count). */
  status?: React.ReactNode;
  children: React.ReactNode;
}) {
  return (
    <div className="pointer-events-none fixed inset-x-0 bottom-6 z-30 flex justify-center px-4">
      <div className="pointer-events-auto flex w-full max-w-xl items-center justify-between gap-4 rounded-2xl border border-border bg-surface-overlay/95 py-2.5 pl-4 pr-2.5 shadow-lg shadow-black/10 backdrop-blur-md">
        <span className="min-w-0 truncate text-[12px] text-muted tabular-nums">
          {status}
        </span>
        <div className="flex shrink-0 items-center gap-2">{children}</div>
      </div>
    </div>
  );
}

/**
 * Shared back/next footer for the question-selection sub-steps (suggested,
 * bank, custom). Shows a running selected-count so HR always knows where
 * they stand without needing to see the full list until Review.
 */
export function WizardStepNav({
  selectedCount,
  onBack,
  onNext,
  nextLabel,
}: {
  selectedCount: number;
  onBack: () => void;
  onNext: () => void;
  nextLabel: string;
}) {
  const { t } = useI18n();
  return (
    <StickyFooterBar status={t('campaigns.wizardSelectedSoFar', { count: selectedCount })}>
      <Button variant="secondary" onClick={onBack}>
        {t('common.previous')}
      </Button>
      <Button onClick={onNext}>{nextLabel}</Button>
    </StickyFooterBar>
  );
}
