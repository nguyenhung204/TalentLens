'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import type { CvDocument } from '@/types/cv';
import type { CvAnalysisResult } from '@/types/cv-analysis';
import {
  FilePdf,
  CheckCircle,
  XCircle,
  Spinner,
  ArrowClockwise,
  Trash,
  ChartBar,
  MagnifyingGlass,
} from '@phosphor-icons/react';

function getFilenameFromPath(doc: { minio_path: string; original_filename?: string | null; id: string }): string {
  // Use original_filename from DB if available
  if (doc.original_filename) return doc.original_filename;

  // Extract from minio_path — last segment
  const segments = doc.minio_path.split('/');
  const lastSegment = segments[segments.length - 1] || '';

  // If last segment looks like a UUID (no extension), show a readable name
  if (/^[0-9a-f-]{36}$/i.test(lastSegment) || !lastSegment.includes('.')) {
    return `CV-${doc.id.slice(0, 8)}.pdf`;
  }

  return lastSegment;
}

function formatUploadDate(dateString: string): string {
  return new Date(dateString).toLocaleDateString(undefined, {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
  });
}

export function CvListItem({
  document,
  analysisResult,
  onAnalyze,
  t,
}: {
  document: CvDocument;
  analysisResult?: CvAnalysisResult | null;
  onAnalyze?: (fileId: string) => void;
  t: (key: string) => string;
}) {
  const router = useRouter();
  const filename = getFilenameFromPath(document);
  const uploadDate = formatUploadDate(document.upload_timestamp);
  const canAnalyze = (document.processing_status === 'completed' || document.processing_status === 'processed') && !analysisResult;

  const handleAnalyze = () => {
    if (onAnalyze) onAnalyze(document.id);
    // Navigate directly to the streaming analysis page
    router.push(`/cv/${document.id}/analysis`);
  };

  return (
    <li className="flex items-center justify-between rounded-md border border-border bg-surface px-4 py-3">
      <div className="flex items-center gap-3 overflow-hidden">
        <FilePdf size={24} className="shrink-0 text-red-500" />
        <div className="min-w-0">
          <p className="truncate text-sm font-medium text-foreground">{filename}</p>
          <p className="text-xs text-muted">{uploadDate}</p>
        </div>
      </div>

      <div className="flex shrink-0 items-center gap-2 ml-3">
        {analysisResult && (
          <span className={`inline-flex items-center rounded-full px-2 py-0.5 text-xs font-semibold ${
            analysisResult.ats_compatibility.overall_score >= 80
              ? 'bg-green-50 text-green-700 dark:bg-green-500/10 dark:text-green-400'
              : analysisResult.ats_compatibility.overall_score >= 60
                ? 'bg-yellow-50 text-yellow-700 dark:bg-yellow-500/10 dark:text-yellow-400'
                : 'bg-red-50 text-red-700 dark:bg-red-500/10 dark:text-red-400'
          }`}>
            ATS {analysisResult.ats_compatibility.overall_score}
          </span>
        )}

        <StatusBadge status={document.processing_status} t={t} />

        {analysisResult && (
          <Link
            href={`/cv/${document.id}/analysis`}
            className="inline-flex items-center gap-1 rounded-md border border-border px-2 py-1 text-xs font-medium text-foreground hover:bg-foreground/4 transition-colors"
          >
            <ChartBar size={12} />
            View
          </Link>
        )}

        {canAnalyze && (
          <button
            onClick={handleAnalyze}
            className="inline-flex items-center gap-1 rounded-md bg-accent px-2.5 py-1 text-xs font-medium text-white hover:bg-accent-hover transition-colors"
          >
            <MagnifyingGlass size={12} />
            Analyze
          </button>
        )}
      </div>
    </li>
  );
}

function StatusBadge({ status, t }: { status: CvDocument['processing_status']; t: (key: string) => string }) {
  switch (status) {
    case 'pending':
    case 'processing':
      return (
        <span className="inline-flex items-center gap-1 rounded-full bg-yellow-50 border border-yellow-200 px-2 py-0.5 text-xs text-yellow-700 dark:bg-yellow-500/10 dark:border-yellow-500/20 dark:text-yellow-400">
          <Spinner size={10} className="animate-spin" />
          {t('cv.processing')}
        </span>
      );
    case 'completed':
    case 'processed':
      return (
        <span className="inline-flex items-center gap-1 rounded-full bg-green-50 border border-green-200 px-2 py-0.5 text-xs text-green-700 dark:bg-green-500/10 dark:border-green-500/20 dark:text-green-400">
          <CheckCircle size={10} weight="fill" />
          {t('cv.completed')}
        </span>
      );
    case 'failed':
      return (
        <span className="inline-flex items-center gap-1 rounded-full bg-red-50 border border-red-200 px-2 py-0.5 text-xs text-red-700 dark:bg-red-500/10 dark:border-red-500/20 dark:text-red-400">
          <XCircle size={10} weight="fill" />
          {t('cv.failed')}
        </span>
      );
    default:
      return null;
  }
}
