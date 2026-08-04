'use client';

import type { ReactNode } from 'react';
import { useI18n } from '@/lib/i18n';
import { answerForLanguage } from '@/lib/expected-answer';
import {
  humanDifficultyKey,
} from '@/lib/question-display';
import {
  facetI18nKey,
  type RecommendCoverage,
  type RecommendMeta,
  type RecommendReason,
  type RecommendSection,
  type RecommendedQuestion,
} from '@/lib/recommend';
import { ExpectedAnswerField } from '@/components/expected-answer-field';

function Chip({ children }: { children: ReactNode }) {
  return (
    <span className="inline-flex rounded-md bg-surface-raised px-2 py-0.5 text-xs text-muted">
      {children}
    </span>
  );
}

interface RecommendPanelProps {
  sections: RecommendSection[];
  recommended: RecommendedQuestion[];
  reason: RecommendReason | null;
  coverage: RecommendCoverage | null;
  meta: RecommendMeta | null;
  language: 'en' | 'vi';
  selectedBankIds: ReadonlySet<string>;
  onToggle: (q: RecommendedQuestion) => void;
  onToggleMany?: (items: RecommendedQuestion[], select: boolean) => void;
}

export function CampaignRecommendPanel({
  sections,
  recommended,
  reason,
  coverage,
  meta,
  language,
  selectedBankIds,
  onToggle,
  onToggleMany,
}: RecommendPanelProps) {
  const { t } = useI18n();

  const displaySections =
    sections.length > 0
      ? sections
      : recommended.length > 0
        ? [
            {
              facet: 'technical' as const,
              label: facetI18nKey('technical'),
              count: recommended.length,
              order: 1,
              items: recommended,
            },
          ]
        : [];

  const selectedInRecommend = recommended.filter((q) =>
    selectedBankIds.has(q.id),
  ).length;

  return (
    <section className="rounded-lg border border-border bg-surface p-5 space-y-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0 space-y-1">
          <h2 className="text-base font-semibold">
            {t('campaigns.wizardRecommended')}
          </h2>
          <p className="text-sm text-muted">
            {t('campaigns.recommend.hrHint')}
          </p>
        </div>
        <p className="shrink-0 rounded-md bg-accent-subtle px-2.5 py-1 text-xs font-medium text-accent">
          {t('campaigns.recommend.pickedCount', {
            picked: selectedInRecommend,
            total: recommended.length,
          })}
        </p>
      </div>

      {reason && reason.jdGroups.length > 0 && (
        <div className="space-y-1.5">
          <p className="text-xs font-medium text-muted">
            {t('campaigns.recommend.matchedRoles')}
          </p>
          <div className="flex flex-wrap gap-1.5">
            {reason.jdGroups
              .filter((g) => g !== 'career')
              .map((g) => (
                <Chip key={`g-${g}`}>{t(`questionBank.hrGroup.${g}`)}</Chip>
              ))}
            {reason.inferredLevel && (
              <Chip>
                {t(`questionBank.difficulty.${reason.inferredLevel}`)}
              </Chip>
            )}
          </div>
        </div>
      )}

      <div className="rounded-md border border-border-subtle bg-surface-raised/60 px-3 py-2.5">
        {!coverage?.enabled ? (
          <p className="text-sm text-muted">
            {t('campaigns.recommend.coverageUnavailable')}
          </p>
        ) : (
          <div className="flex flex-wrap items-baseline justify-between gap-2">
            <div>
              <p className="text-sm font-medium">
                {t('campaigns.recommend.coverageTitle')}
              </p>
              <p className="mt-0.5 text-xs text-muted">
                {t('campaigns.recommend.coverageSummary', {
                  matched: coverage.recommended.matched.length,
                  total:
                    coverage.recommended.matched.length +
                    coverage.recommended.missing.length,
                })}
              </p>
            </div>
            {meta?.coveragePercent != null && (
              <p className="text-lg font-semibold tabular-nums text-accent">
                {meta.coveragePercent}%
              </p>
            )}
          </div>
        )}
      </div>

      <div className="max-h-[min(36rem,60vh)] space-y-6 overflow-y-auto pr-1">
        {displaySections.length === 0 ? (
          <p className="text-sm text-muted">{t('campaigns.wizardBrowseHint')}</p>
        ) : (
          displaySections.map((section) => {
            const allSelected =
              section.items.length > 0 &&
              section.items.every((q) => selectedBankIds.has(q.id));
            return (
              <div key={section.facet} className="space-y-2.5">
                <div className="flex flex-wrap items-end justify-between gap-2 border-b border-border-subtle pb-2">
                  <div className="min-w-0">
                    <h3 className="text-sm font-semibold">
                      {t(facetI18nKey(section.facet))}
                      <span className="ml-2 text-xs font-normal text-muted tabular-nums">
                        {section.count}
                      </span>
                    </h3>
                    <p className="mt-0.5 text-xs text-muted">
                      {t(`campaigns.recommend.facetHint.${section.facet}`)}
                    </p>
                  </div>
                  {onToggleMany && section.items.length > 0 && (
                    <button
                      type="button"
                      className="text-xs font-medium text-accent hover:underline"
                      onClick={() => onToggleMany(section.items, !allSelected)}
                    >
                      {allSelected
                        ? t('campaigns.recommend.deselectSection')
                        : t('campaigns.recommend.selectSection')}
                    </button>
                  )}
                </div>

                <ul className="space-y-2">
                  {section.items.map((q) => {
                    const checked = selectedBankIds.has(q.id);
                    const text =
                      language === 'vi'
                        ? q.question_text_vi || q.question_text_en
                        : q.question_text_en;
                    const expected = answerForLanguage(
                      language,
                      q.expected_answer_en,
                      q.expected_answer_vi,
                    );
                    const difficulty = humanDifficultyKey(q.difficulty);

                    return (
                      <li key={q.id}>
                        <div
                          className={`rounded-md border p-3 transition-colors ${
                            checked
                              ? 'border-accent/40 bg-accent-subtle/50'
                              : 'border-border-subtle hover:bg-surface-raised'
                          }`}
                        >
                          <label className="flex cursor-pointer gap-3">
                            <input
                              type="checkbox"
                              className="mt-1"
                              checked={checked}
                              onChange={() => onToggle(q)}
                            />
                            <div className="min-w-0 flex-1">
                              <p className="text-sm leading-snug text-foreground">
                                {text}
                              </p>
                              <div className="mt-1.5 flex flex-wrap gap-1.5">
                                {difficulty && (
                                  <Chip>
                                    {t(
                                      `questionBank.difficulty.${difficulty}`,
                                    )}
                                  </Chip>
                                )}
                              </div>
                            </div>
                          </label>
                          <div className="mt-2 pl-7">
                            <ExpectedAnswerField
                              readOnly
                              compact
                              value={expected}
                              label={t('campaigns.expectedAnswerSample')}
                              hint={t('campaigns.expectedAnswerSampleNote')}
                            />
                          </div>
                        </div>
                      </li>
                    );
                  })}
                </ul>
              </div>
            );
          })
        )}
      </div>
    </section>
  );
}
