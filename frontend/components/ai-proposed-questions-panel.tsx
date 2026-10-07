'use client';

import { Sparkle, ArrowRight, Check } from '@phosphor-icons/react';
import { useI18n } from '@/lib/i18n';
import { Button } from '@/components/ui/button';
import type { AiProposedQuestion } from '@/features/campaigns/api';

interface AiProposedQuestionsPanelProps {
  proposals: AiProposedQuestion[];
  loading: boolean;
  remainingChanges: number;
  maxChanges: number;
  onRequestProposals: () => void;
  onApply: (q: AiProposedQuestion) => void;
  onAddDirect?: (q: AiProposedQuestion) => void;
}

export function AiProposedQuestionsPanel({
  proposals,
  loading,
  remainingChanges,
  maxChanges,
  onRequestProposals,
  onApply,
  onAddDirect,
}: AiProposedQuestionsPanelProps) {
  const { t } = useI18n();
  const isExhausted = remainingChanges <= 0;

  return (
    <div className="rounded-xl border border-accent/25 bg-accent-subtle/30 p-5 space-y-4 shadow-xs">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="space-y-1">
          <div className="flex items-center gap-2">
            <div className="flex h-7 w-7 items-center justify-center rounded-lg bg-accent/15 text-accent">
              <Sparkle size={18} weight="fill" />
            </div>
            <h3 className="text-[14px] font-semibold text-foreground">
              {t('campaigns.aiProposeTitle')}
            </h3>
            <span
              className={`inline-flex items-center rounded-full px-2.5 py-0.5 text-[11px] font-medium ${
                isExhausted
                  ? 'bg-warning/15 text-warning border border-warning/30'
                  : 'bg-accent/15 text-accent border border-accent/20'
              }`}
            >
              {isExhausted
                ? t('campaigns.aiProposeExhausted', { max: maxChanges })
                : t('campaigns.aiProposeRemaining', { remaining: remainingChanges, max: maxChanges })}
            </span>
          </div>
          <p className="text-[12px] text-muted">
            {t('campaigns.aiProposeSubtitle')}
          </p>
        </div>

        <Button
          variant="secondary"
          size="sm"
          loading={loading}
          disabled={loading || isExhausted}
          onClick={onRequestProposals}
          className="flex items-center gap-1.5 shrink-0"
        >
          <Sparkle size={15} weight="fill" className="text-accent" />
          <span>
            {proposals.length > 0
              ? t('campaigns.aiProposeRegenerate')
              : t('campaigns.aiProposeAction')}
          </span>
        </Button>
      </div>

      {loading && (
        <div className="grid grid-cols-1 gap-3 md:grid-cols-3 pt-2">
          {[1, 2, 3].map((i) => (
            <div
              key={i}
              className="h-44 rounded-lg border border-border bg-surface p-4 animate-pulse space-y-3"
            >
              <div className="h-4 w-24 bg-border/60 rounded" />
              <div className="h-10 w-full bg-border/40 rounded" />
              <div className="h-14 w-full bg-border/30 rounded" />
            </div>
          ))}
        </div>
      )}

      {!loading && proposals.length > 0 && (
        <div className="grid grid-cols-1 gap-3 md:grid-cols-3 pt-1">
          {proposals.map((item, idx) => (
            <div
              key={idx}
              className="flex flex-col justify-between rounded-lg border border-border bg-surface p-4 shadow-2xs transition-all hover:border-accent/40 hover:shadow-xs"
            >
              <div className="space-y-2.5">
                <div className="flex items-center justify-between gap-1 text-[11px]">
                  <span className="font-semibold text-accent uppercase tracking-wider">
                    {t('campaigns.aiProposeOption', { index: idx + 1 })}
                  </span>
                  {item.topic && (
                    <span
                      title={item.topic}
                      className="truncate rounded bg-muted/15 px-2 py-0.5 text-muted max-w-[150px] font-medium"
                    >
                      {item.topic}
                    </span>
                  )}
                </div>

                <p className="text-[13px] font-medium text-foreground leading-snug">
                  {item.question_text}
                </p>

                {item.expected_answer && (
                  <div className="rounded-md border border-border-subtle bg-surface-subtle p-2.5 text-[11px] text-muted leading-relaxed">
                    <span className="font-semibold text-foreground">
                      {t('campaigns.expectedAnswerCampaign')}:{' '}
                    </span>
                    <span>{item.expected_answer}</span>
                  </div>
                )}
              </div>

              <div className="mt-4 flex flex-col gap-1.5 pt-3 border-t border-border-subtle">
                <Button
                  variant="secondary"
                  size="sm"
                  onClick={() => onApply(item)}
                  className="w-full text-[12px] h-8 justify-center"
                >
                  <span>{t('campaigns.aiProposeUseAndEdit')}</span>
                  <ArrowRight size={13} className="ml-1" />
                </Button>
                {onAddDirect && (
                  <Button
                    variant="secondary"
                    size="sm"
                    onClick={() => onAddDirect(item)}
                    className="w-full text-[12px] h-8 justify-center text-accent hover:text-accent-hover"
                  >
                    <Check size={13} className="mr-1" />
                    <span>{t('campaigns.aiProposeAddDirect')}</span>
                  </Button>
                )}
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
