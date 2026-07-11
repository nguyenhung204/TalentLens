'use client';

import type { CvAnalysisResult } from '@/types/cv-analysis';
import {
  ChartBar,
  Shield,
  Layout,
  Warning,
  Lightning,
  ArrowRight,
} from '@phosphor-icons/react';

interface CvAnalysisSummaryProps {
  analysisResult: CvAnalysisResult | null;
  fileId: string;
  onAnalyze?: (fileId: string) => void;
  t: (key: string) => string;
}

function getLayoutRatingColor(rating: string): string {
  switch (rating) {
    case 'excellent':
      return 'text-green-400';
    case 'good':
      return 'text-emerald-400';
    case 'fair':
      return 'text-yellow-400';
    case 'poor':
      return 'text-red-400';
    default:
      return 'text-foreground/50';
  }
}

function getAtsScoreColor(score: number): string {
  if (score >= 80) return 'bg-green-900/20 text-green-400';
  if (score >= 60) return 'bg-emerald-900/20 text-emerald-400';
  if (score >= 40) return 'bg-yellow-900/20 text-yellow-400';
  return 'bg-red-900/20 text-red-400';
}

export function CvAnalysisSummary({
  analysisResult,
  fileId,
  onAnalyze,
  t,
}: CvAnalysisSummaryProps) {
  if (!analysisResult) {
    return (
      <div className="flex items-center gap-2 rounded-md border border-foreground/10 bg-foreground/5 px-3 py-2">
        <Lightning size={16} className="shrink-0 text-foreground/40" />
        <span className="text-xs text-foreground/50">{t('cv.analysis.notAnalyzed')}</span>
        {onAnalyze && (
          <button
            onClick={() => onAnalyze(fileId)}
            className="ml-auto shrink-0 rounded-md bg-primary/10 px-2.5 py-1 text-xs font-medium text-primary hover:bg-primary/20 transition-colors"
          >
            {t('cv.analysis.analyze')}
          </button>
        )}
      </div>
    );
  }

  const { ats_compatibility, analysis_confidence, layout_evaluation, weakness_report } =
    analysisResult;
  const atsScore = ats_compatibility.overall_score;
  const weaknessCount = weakness_report.length;

  return (
    <div className="flex items-center gap-3 rounded-md border border-foreground/10 bg-foreground/5 px-3 py-2">
      <div className="flex items-center gap-3 overflow-hidden">
        {/* ATS Score Badge */}
        <span
          className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-xs font-semibold ${getAtsScoreColor(atsScore)}`}
          title={t('cv.analysis.atsScore')}
        >
          <ChartBar size={12} weight="fill" />
          {atsScore}
        </span>

        {/* Confidence */}
        <span
          className="inline-flex items-center gap-1 text-xs text-foreground/60"
          title={t('cv.analysis.confidence')}
        >
          <Shield size={12} />
          {Math.round(analysis_confidence * 100)}%
        </span>

        {/* Layout Rating */}
        <span
          className={`inline-flex items-center gap-1 text-xs font-medium ${getLayoutRatingColor(layout_evaluation.quality_rating)}`}
          title={t('cv.analysis.layoutRating')}
        >
          <Layout size={12} />
          {layout_evaluation.quality_rating}
        </span>

        {/* Weakness Count */}
        <span
          className="inline-flex items-center gap-1 text-xs text-foreground/60"
          title={t('cv.analysis.weaknesses')}
        >
          <Warning size={12} />
          {weaknessCount}
        </span>
      </div>

      {/* View Analysis Link */}
      <a
        href={`/cv/${fileId}/analysis`}
        className="ml-auto inline-flex shrink-0 items-center gap-1 rounded-md px-2 py-1 text-xs font-medium text-primary hover:bg-primary/10 transition-colors"
      >
        {t('cv.analysis.viewAnalysis')}
        <ArrowRight size={12} />
      </a>
    </div>
  );
}
